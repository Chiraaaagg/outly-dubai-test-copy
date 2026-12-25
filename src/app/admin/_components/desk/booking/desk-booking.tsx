"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import {
  approve,
  cancelLink,
  cancelPayment,
  checkPrice,
  moveToManual,
  refreshForApproval,
  replaceLink,
  requestApproval,
  reviewChange,
  sendEmailCode,
  sendPaymentLink,
  takePayment,
  updateClient,
  withdrawApproval,
} from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { StatusPill } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Button } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import type { CrmChip, DeskFileView, DeskLabel } from "@/server/staffdesk/contracts";
import { dateKey, fmtDayTime, fmtMinor, fmtTime } from "../format";
import { BookingForm } from "./booking-form";
import type { ClientInput } from "./client-form";
import { HandOverDialog, ManualDialog, WithdrawDialog } from "./dialogs";
import { checkIsLive, nextSteps, wayBack, type NextStep } from "./next-step";
import { openForPrint } from "./open-ticket";
import { deliveryShown, Rail } from "./rail";
import { approvalRefused, isBooked, isUnconfirmed, ticketToPrint } from "./text";
import { useClock, useCountdownNotice } from "./use-clock";
import { useDraft, useIntentKey, useRunner, useStatusPoll } from "./use-desk-file";
import { TeamNotes } from "./team-notes";
import { useKeepFocus } from "./use-keep-focus";

const EDITED: DeskLabel = { text: "Price not checked", tone: "neutral", next: "Check the price", rank: 0 };

/**
 * One booking on the Desk (plan 2.14): folded steps on the left, one rail with one main button on the right. The same
 * screen for every client. `view` and `qr` are drawn by the server; this component only asks, and shows the answer.
 */
export function DeskBooking({ view, serverNow, qr }: { view: DeskFileView; serverNow: number; qr: ReactNode }) {
  const fileId = view.id;
  const now = useClock(serverNow);
  const runner = useRunner();
  const side = useRunner();
  // The client form and the dialogs show their own refusals.
  const forms = useRunner();
  const linkKey = useIntentKey();
  const { draft, edited, saving, error, edit, flush } = useDraft(view);
  const editor = useMemo(() => ({ draft, edited, saving, error, edit, flush }), [draft, edited, saving, error, edit, flush]);
  const { quiet, offline } = useStatusPoll(view);
  const [dialog, setDialog] = useState<"handover" | "manual" | "withdraw" | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useKeepFocus(rail, bar);

  // An edit that is not saved yet has no price: what the server knew before does not belong to it.
  const shown = useMemo<DeskFileView>(() => (edited ? { ...view, check: null, refusal: null, previousTotalMinor: null } : view), [edited, view]);
  const phase = edited ? "draft" : view.status.phase;
  const label = edited ? EDITED : view.status.label;
  const live = checkIsLive(shown, now);

  /* ---------------------------------------------------- one polite live region */

  const [spoken, setSpoken] = useState("");
  const say = useCallback((text: string) => setSpoken(text), []);
  const lastLabel = useRef(label.text);
  useEffect(() => {
    if (lastLabel.current === label.text) return;
    lastLabel.current = label.text;
    say(label.text);
  }, [label.text, say]);
  const awaiting = phase === "awaiting" ? view.payment : null;
  useCountdownNotice("Price check", phase === "priced" || phase === "approved" ? (shown.check?.expiresAt ?? null) : null, now, say);
  useCountdownNotice(awaiting?.kind === "link" ? "Payment link" : "Payment time", awaiting?.expiresAt ?? null, now, say);

  /* ----------------------------------- a manager opens a request: one fresh check */

  const { run, busy, failure, clearFailure } = runner;
  const request = phase === "approval_requested" && view.can.approve ? (view.approval?.requestedAt ?? null) : null;
  const [recheck, setRecheck] = useState<{ request: string; ok: boolean } | null>(null);
  const rechecked = request !== null && recheck?.request === request && recheck.ok;
  const askedFor = useRef<string | null>(null);
  const recheckNow = useCallback(async () => {
    if (!request) return;
    const result = await run("recheck", () => refreshForApproval(fileId));
    if (!result) return;
    setRecheck({ request, ok: result.ok });
    if (result.ok) say(result.data.changes.length ? "Checked again. Something changed." : "Checked again. Nothing changed.");
  }, [request, run, fileId, say]);
  useEffect(() => {
    // In the browser only, never while the page is drawn or prefetched. Once per request; after that the button does it.
    if (!request || askedFor.current === request || busy !== null) return;
    askedFor.current = request;
    void recheckNow();
  }, [request, busy, recheckNow]);

  /* ----------------------------------------------- the client's email code, once */

  const [codeDue, setCodeDue] = useState(false);
  const { run: runSide, busy: sideBusy } = side;
  const { choice, emailChecked, codeSentAt } = view.delivery;
  const codeWanted = codeDue && live && deliveryShown(shown, phase) && Boolean(view.client.email) && !emailChecked && choice !== "by_staff" && codeSentAt === null;
  useEffect(() => {
    // Only after a price check made on this screen, and once: everything later is the "Send a new code" button.
    if (!codeWanted || sideBusy !== null) return;
    setCodeDue(false);
    void runSide("code", () => sendEmailCode(fileId));
  }, [codeWanted, sideBusy, runSide, fileId]);

  // "Could not reach the Desk" is stale once the page shows that the booking moved on.
  const lastPhase = useRef(view.status.phase);
  useEffect(() => {
    if (lastPhase.current === view.status.phase) return;
    lastPhase.current = view.status.phase;
    if (failure?.code === "unreachable") clearFailure();
  }, [view.status.phase, failure, clearFailure]);

  /* --------------------------------------------------------------------- acts */

  const { main, second } = nextSteps(shown, phase, { live, rechecked });
  const mainBusy = main !== null && (busy === main.kind || (main.kind === "recheck" && recheck?.request !== request));

  const check = () =>
    run("check", async () => {
      const refused = await flush();
      if (refused) return refused;
      const result = await checkPrice(fileId);
      if (result.ok) setCodeDue(true);
      return result;
    });

  const replace = async (step: NextStep) => {
    const old = view.payment?.kind === "link" ? view.payment.linkId : fileId;
    const result = await run("replace", () => replaceLink({ fileId, approveOwn: step.approveOwn || undefined, idempotencyKey: linkKey(`replace:${old}`) }));
    // No new link: the total or the terms moved, or it needs an approval. The page now shows the fresh check.
    if (result?.ok && !result.data.linkId) say("Price checked. Read the total before you send a new link.");
  };

  const act = async (step: NextStep) => {
    if (step.kind === "check") return void (await check());
    if (step.kind === "recheck") return recheckNow();
    if (step.kind === "replace") return replace(step);
    if (step.kind === "print") {
      const doc = ticketToPrint(view);
      if (doc) await run("print", () => openForPrint(doc.href));
      return;
    }
    const quoteId = shown.check?.quoteId;
    if (!quoteId) return;
    const approveOwn = step.approveOwn || undefined;
    if (step.kind === "request") await run("request", () => requestApproval(fileId, quoteId));
    else if (step.kind === "approve") await run("approve", async () => approvalRefused(await approve(fileId, quoteId)));
    // The quote itself makes a repeated press give the same payment.
    else if (step.kind === "pay") await run("pay", () => takePayment({ fileId, quoteId, approveOwn }));
    else await run("link", () => sendPaymentLink({ fileId, quoteId, approveOwn, idempotencyKey: linkKey(`link:${quoteId}`) }));
  };

  const review = () => {
    const quoteId = shown.check?.quoteId;
    if (quoteId) void run("review", () => reviewChange(fileId, quoteId));
  };
  const { run: runForm } = forms;
  const saveClient = useCallback((c: ClientInput): Promise<ActionResult<void> | null> => runForm("client", () => updateClient(fileId, c)), [runForm, fileId]);
  const stop = async (name: "cancel" | "cancel-link", call: () => Promise<ActionResult<{ result: "cancelled" | "closing" }>>) => {
    const result = await run(name, call);
    if (result?.ok) say(result.data.result === "cancelled" ? "Payment cancelled" : "Closing the payment page. Do not take other money yet.");
  };

  const today = dateKey(now);
  const reference = view.payment?.reference ?? null;
  // A link that closed because the price moved has no total worth reading out.
  const total = phase === "link_changed" || edited ? null : (view.payment ?? shown.check);
  const mayMove = view.can.moveToManual || (view.can.cancelPayment && view.payment?.kind === "qr");

  return (
    <>
      <Link href="/admin/desk" className="-ml-1 inline-flex min-h-11 items-center gap-1.5 rounded px-1 text-sm font-semibold text-ink-700 hover:text-ink-900">
        <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Desk
      </Link>
      <header className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h1 className="min-w-0 text-2xl leading-tight break-words sm:text-[1.75rem]">{view.client.name}</h1>
        {/* An open change request is what a person acts on, as in the lists. */}
        {isBooked(phase) && view.change?.open ? <StatusPill tone="warning">Change asked</StatusPill> : <StatusPill tone={label.tone}>{label.text}</StatusPill>}
        {reference ? (
          <p className="text-sm text-ink-700 tnum">
            {reference}
            {isUnconfirmed(view.status.phase) ? ", not confirmed yet" : ""}
          </p>
        ) : null}
        <p className="text-sm text-ink-600 sm:ml-auto">
          {view.handover ? `Handed over by ${view.handover.from} to ${view.handover.to}, ${fmtTime(view.handover.at)}` : `Prepared by ${view.preparedBy.name}`}
        </p>
      </header>
      <p role="status" aria-live="polite" className="sr-only">
        {spoken}
      </p>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:grid-rows-[auto_auto_1fr]">
        <BookingForm view={view} editor={editor} today={today} onSaveClient={saveClient} />
        <div className="h-full min-w-0 lg:row-span-3">
          <Rail
            panel={rail}
            view={shown}
            phase={phase}
            now={now}
            live={live}
            qr={qr}
            runner={runner}
            side={side}
            main={main}
            second={second}
            mainBusy={mainBusy}
            rechecked={rechecked}
            quiet={quiet}
            offline={offline}
            onStep={(step) => void act(step)}
            onReview={review}
            onCancelPayment={() => void stop("cancel", () => cancelPayment(fileId))}
            onCancelLink={() => void stop("cancel-link", () => cancelLink(fileId))}
            onManual={mayMove ? () => setDialog("manual") : null}
            onRefusedToManual={() => void run("manual", () => moveToManual(fileId, (view.refusal?.text ?? "The Desk cannot book it").slice(0, 200)))}
            onHandOver={() => setDialog("handover")}
            onWithdraw={() => (wayBack(shown, phase)?.confirm ? setDialog("withdraw") : void run("withdraw", () => withdrawApproval(fileId)))}
          />
        </div>
        <TeamNotes fileId={fileId} notes={view.notes} />
        <Log log={view.log} crm={view.crm} today={today} />
      </div>
      {main ? (
        <div ref={bar} className="h-20 lg:hidden">
          <StickyActionBar
            label="Next step"
            summary={
              total ? (
                <p className="font-display text-lg font-bold tnum">
                  <PriceText text={fmtMinor(total.totalMinor, total.currency)} />
                </p>
              ) : (
                <p className="text-sm text-ink-700">Price not checked</p>
              )
            }
            action={
              <Button className={main.label.length > 20 ? undefined : "min-[375px]:whitespace-nowrap"} onClick={() => void act(main)} disabled={main.disabled || busy !== null} loading={mainBusy} loadingLabel={main.busy}>
                {main.label}
              </Button>
            }
          />
        </div>
      ) : null}
      {dialog === "handover" ? <HandOverDialog fileId={fileId} runner={forms} onClose={() => setDialog(null)} /> : null}
      {dialog === "withdraw" ? <WithdrawDialog fileId={fileId} runner={forms} onClose={() => setDialog(null)} /> : null}
      {dialog === "manual" ? <ManualDialog fileId={fileId} paymentOpen={view.payment?.kind === "qr" && view.can.cancelPayment} runner={forms} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

const CRM: Record<CrmChip, string> = { waiting: "Bitrix: waiting", saved: "Saved in Bitrix", not_sent: "Not sent to Bitrix" };

function Log({ log, crm, today }: { log: DeskFileView["log"]; crm: CrmChip; today: string }) {
  return (
    <details className="rounded-[var(--radius-card)] border border-ink-200 bg-paper">
      <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 px-5 text-sm font-semibold">
        <span>
          Log, {log.length} {log.length === 1 ? "entry" : "entries"}
        </span>
        <span className="font-normal text-ink-600">{CRM[crm]}</span>
      </summary>
      <ol className="space-y-2 border-t border-ink-200 px-5 py-4 text-sm">
        {log.map((l, i) => (
          <li key={i} className="flex gap-3">
            <time dateTime={l.at} className="shrink-0 text-ink-600 tnum">
              {dateKey(l.at) === today ? fmtTime(l.at) : fmtDayTime(l.at)}
            </time>
            <span className="min-w-0 break-words">
              <span className="font-semibold">{l.who}</span>: {l.text}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
