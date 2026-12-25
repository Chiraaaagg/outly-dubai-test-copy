"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/primitives";
import type { PayLinkView } from "@/lib/pay-link";
import { EmailCode } from "./email-code";
import { checkEmailCode, fetchPayView, PAY_UNREACHABLE_TEXT, sendEmailCode, startPayment } from "./pay-api";
import { canPay, PAY_RETURNED_TEXT, payStateText, refreshesItself, refreshWhileVisible, watchBooked } from "./pay-state";
import { readPayArrival, type PayReturn } from "./pay-token";
import { PayHeading, PayView } from "./pay-view";

export type PayPhase =
  | { kind: "loading" }
  /** Back from the payment page, but this tab doesn't hold the link. */
  | { kind: "returned" }
  | { kind: "failed"; busy: boolean }
  | { kind: "view"; view: PayLinkView };

const FAILED_TITLE = "We couldn't open your booking";

/** The state in words, for the page's one live region. Empty where the page waits for the client. */
export function payAnnouncement(phase: PayPhase, returned: PayReturn | null): string {
  if (phase.kind === "loading") return "Loading your booking";
  if (phase.kind === "failed") return FAILED_TITLE;
  if (phase.kind === "returned") return `${PAY_RETURNED_TEXT.title}. ${PAY_RETURNED_TEXT.body}`;
  const { state, cancelRefused } = phase.view;
  if (state === "open" || canPay(state, returned)) return "";
  const { title, body } = payStateText({ state, cancelRefused });
  return `${title}. ${body}`;
}

const BROKEN_LINK: PayPhase = { kind: "view", view: { state: "unavailable", summary: null, reference: null, email: null } };

/**
 * The client's payment page. The token lives in a ref (and this tab's
 * sessionStorage, pay-token.ts), never in state, an address or the markup.
 */
export function PayClient() {
  const token = useRef<string | null>(null);
  const opened = useRef(false);
  /** Bumped by everything that makes an older answer stale: only the newest one is shown. */
  const turn = useRef(0);
  const [phase, setPhase] = useState<PayPhase>({ kind: "loading" });
  const [returned, setReturned] = useState<PayReturn | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ on: "heading" | "button" } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (): Promise<boolean> => {
    if (!token.current) return false;
    const mine = ++turn.current;
    const r = await fetchPayView(token.current);
    if (mine !== turn.current) return r.ok;
    // A refresh that fails keeps what is on screen.
    setPhase((now) => (r.ok ? { kind: "view", view: r.view } : now.kind === "view" ? now : { kind: "failed", busy: r.busy }));
    return r.ok;
  }, []);

  const open = useCallback(() => {
    const arrival = readPayArrival(window);
    token.current = arrival.token;
    turn.current++;
    setReturned(arrival.returned);
    setBusy(false);
    setNotice(null);
    setPhase(arrival.token ? { kind: "loading" } : arrival.returned ? { kind: "returned" } : BROKEN_LINK);
    void load();
  }, [load]);

  useEffect(() => {
    // Strict mode runs effects twice; the address is read once.
    if (!opened.current) {
      opened.current = true;
      open();
    }
    // Another link opened in this same tab only changes the fragment.
    const onHash = () => {
      if (window.location.hash && window.location.hash !== "#main") open();
    };
    // The browser's back button can bring this page back exactly as it was left: with a shut button.
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setBusy(false);
      void load();
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("pageshow", onShow);
    };
  }, [open, load]);

  const state = phase.kind === "view" ? phase.view.state : null;
  const lastDay = phase.kind === "view" ? (phase.view.summary?.lastDay ?? null) : null;
  useEffect(() => {
    if (!state || busy) return;
    if (refreshesItself(state)) return refreshWhileVisible(load);
    return state === "ticket_ready" ? watchBooked(load, lastDay) : undefined;
  }, [state, lastDay, busy, load]);

  // Only after something the person pressed. A state that changes by itself is announced and leaves focus alone.
  useEffect(() => {
    if (focus) (focus.on === "button" ? button : heading).current?.focus();
  }, [focus]);

  const pay = async () => {
    const value = token.current;
    if (!value) return;
    turn.current++;
    setBusy(true);
    setNotice(null);
    const r = await startPayment(value);
    // Another link was opened in this tab meanwhile.
    if (value !== token.current) return;
    if (r.kind === "redirect") {
      // Stays shut: the page is leaving.
      window.location.assign(r.url);
      return;
    }
    const view = r.view;
    if (view) setPhase({ kind: "view", view });
    setNotice(r.text);
    setBusy(false);
    setFocus({ on: view && !canPay(view.state, returned) ? "heading" : "button" });
  };

  const retry = async () => {
    setPhase({ kind: "loading" });
    await load();
    setFocus({ on: "heading" });
  };

  const emailChecked = () => {
    turn.current++;
    setPhase((now) =>
      now.kind === "view" && now.view.email ? { kind: "view", view: { ...now.view, email: { ...now.view.email, checked: true } } } : now,
    );
  };

  return (
    <>
      <p className="sr-only" role="status" aria-live="polite">
        {payAnnouncement(phase, returned)}
      </p>
      {phase.kind === "loading" ? <Skeleton className="h-72 w-full rounded-[var(--radius-card)]" /> : null}
      {phase.kind === "returned" ? <PayReturned /> : null}
      {phase.kind === "failed" ? (
        <>
          <PayHeading ref={heading}>{FAILED_TITLE}</PayHeading>
          <p className="mt-2 text-ink-700">{phase.busy ? "Too many tries. Wait a minute, then try again." : PAY_UNREACHABLE_TEXT}</p>
          <Button block size="lg" className="mt-5" onClick={() => void retry()}>
            Try again
          </Button>
        </>
      ) : null}
      {phase.kind === "view" ? (
        <PayView
          view={phase.view}
          returned={returned}
          busy={busy}
          notice={notice}
          onPay={() => void pay()}
          headingRef={heading}
          buttonRef={button}
          email={
            // Once the ticket is ready it is too late to add the address.
            phase.view.email && (phase.view.email.checked || phase.view.state !== "ticket_ready") ? (
              // The key keeps what was typed when the page moves on to the next state.
              <EmailCode
                key="email"
                email={phase.view.email}
                onSend={() => sendEmailCode(token.current ?? "")}
                onCheck={(code) => checkEmailCode(token.current ?? "", code)}
                onChecked={emailChecked}
              />
            ) : null
          }
        />
      ) : null}
    </>
  );
}

export function PayReturned() {
  return (
    <>
      <PayHeading>{PAY_RETURNED_TEXT.title}</PayHeading>
      <p className="mt-2 text-ink-700">{PAY_RETURNED_TEXT.body}</p>
      <p className="mt-4 text-sm text-ink-600">{PAY_RETURNED_TEXT.more}</p>
    </>
  );
}
