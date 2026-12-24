"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deskStatus, updateDraft } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import type { DeskDraft, DeskFileView } from "@/server/staffdesk/contracts";
import { reach, refusalText } from "../home/reach";
import { nextAskMs, quietMinutes } from "./next-step";

/**
 * How the booking screen talks to the server. The page is drawn by the server from stored facts; every action is
 * followed by one fresh read of the page (which also draws the payment QR, so no encoder is in the browser).
 */

export type Refusal = Extract<ActionResult<unknown>, { ok: false }>;

export interface Runner {
  /** The action in progress, until the page shows its result. Everything that acts is off meanwhile. */
  busy: string | null;
  failure: Refusal | null;
  clearFailure: () => void;
  /** Runs one action. A second press while one runs does nothing and answers null. */
  run: <T>(name: string, call: () => Promise<ActionResult<T>>) => Promise<ActionResult<T> | null>;
}

export function useRunner(): Runner {
  const router = useRouter();
  const [running, setRunning] = useState<string | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const [failure, setFailure] = useState<Refusal | null>(null);
  // A ref, not state: the second press of a double press comes before the next render.
  const lock = useRef(false);

  const run = useCallback(
    async <T,>(name: string, call: () => Promise<ActionResult<T>>) => {
      if (lock.current) return null;
      lock.current = true;
      setRunning(name);
      setFailure(null);
      const result = await reach(call);
      lock.current = false;
      setRunning(null);
      setSettling(name);
      if (!result.ok) setFailure(result);
      // Also after a refusal or no answer: the booking may have moved on.
      startRefresh(() => router.refresh());
      return result;
    },
    [router],
  );
  const clearFailure = useCallback(() => setFailure(null), []);
  return { busy: running ?? (refreshing ? settling : null), failure, clearFailure, run };
}

/** One key per intent: a repeated press sends the same key; a new quote, link or payment starts a new one. */
export function useIntentKey(): (intent: string) => string {
  const last = useRef<{ intent: string; key: string } | null>(null);
  return useCallback((intent) => {
    if (last.current?.intent !== intent) last.current = { intent, key: crypto.randomUUID() };
    return last.current.key;
  }, []);
}

const SAVE_AFTER_MS = 350;

export interface DraftEditor {
  draft: DeskDraft;
  /** The screen holds an edit the server's view does not show yet. */
  edited: boolean;
  saving: boolean;
  error: string | null;
  edit: (next: DeskDraft) => void;
  /** Saves what waits. A refusal when it could not be saved; the edit stays on the screen. */
  flush: () => Promise<Refusal | null>;
}

/** Edits show at once and are saved a moment later, one save at a time. A failed save keeps what was typed. */
export function useDraft(view: DeskFileView): DraftEditor {
  const router = useRouter();
  const fileId = view.id;
  const [local, setLocal] = useState<DeskDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = useRef<DeskDraft | null>(null);
  const work = useRef<Promise<Refusal | null> | null>(null);
  const timer = useRef(0);

  const flush = useCallback((): Promise<Refusal | null> => {
    window.clearTimeout(timer.current);
    if (work.current) return work.current;
    if (!waiting.current) return Promise.resolve(null);
    const save = async (): Promise<Refusal | null> => {
      setSaving(true);
      setError(null);
      let refusal: Refusal | null = null;
      while (!refusal && waiting.current) {
        const sent: DeskDraft = waiting.current;
        const result = await reach(() => updateDraft(fileId, sent));
        if (!result.ok) refusal = result;
        else if (waiting.current === sent) waiting.current = null;
      }
      work.current = null;
      setSaving(false);
      if (refusal) setError(refusalText(refusal));
      router.refresh();
      return refusal;
    };
    work.current = save();
    return work.current;
  }, [fileId, router]);

  const edit = useCallback(
    (next: DeskDraft) => {
      waiting.current = next;
      setLocal(next);
      setError(null);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_AFTER_MS);
    },
    [flush],
  );

  // A fresh view replaces the edit once it is saved, or when the booking can no longer be changed.
  useEffect(() => {
    if (!view.can.edit) {
      window.clearTimeout(timer.current);
      waiting.current = null;
      setError(null);
    }
    if (!waiting.current && !work.current) setLocal(null);
  }, [view]);

  // Leaving the page within the short wait still saves the last edit.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const last = waiting.current;
      if (last && !work.current) void reach(() => updateDraft(fileId, last));
    },
    [fileId],
  );

  const shown = view.can.edit ? local : null;
  return { draft: shown ?? view.draft, edited: shown !== null, saving, error, edit, flush };
}

/**
 * The light poll (plan 2.14): while the server says something is waited for, and rarely while a ticket is ready
 * (`nextAskMs`). Never in a hidden tab, slower the longer nothing changes. Coming back to the tab asks once in any case. A changed token reads the page again.
 */
export function useStatusPoll(view: DeskFileView): { quiet: number | null; offline: boolean } {
  const router = useRouter();
  const { id: fileId, pollAfterMs } = view;
  // The effect starts again on the token, not on every fresh view object.
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  });
  const { token, waiting } = view.status;
  const [quiet, setQuiet] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const since = Date.now();
    let timer = 0;
    let missed = 0;
    let asking = false;
    let over = false;
    let more = waiting;
    const plan = () => {
      window.clearTimeout(timer);
      if (over || document.hidden) return;
      const now = Date.now();
      const delay = nextAskMs(latest.current, more, now - since, now);
      if (delay !== null) timer = window.setTimeout(ask, delay);
    };
    async function ask() {
      if (asking) return;
      asking = true;
      const result = await reach(() => deskStatus(fileId));
      asking = false;
      if (over) return;
      missed = result.ok ? 0 : missed + 1;
      setOffline(missed >= 3);
      if (result.ok) {
        more = result.data.waiting;
        // The fresh view carries the new token and starts this effect again.
        if (result.data.token !== token) router.refresh();
      }
      setQuiet(more ? quietMinutes(Date.now() - since) : null);
      plan();
    }
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void ask();
    };
    setQuiet(null);
    plan();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      over = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [fileId, token, waiting, pollAfterMs, router]);

  return { quiet, offline };
}
