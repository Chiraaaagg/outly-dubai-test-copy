import { quietPollMs } from "@/lib/quiet-poll";
import type { DeskFileView, DeskPhase } from "@/server/staffdesk/contracts";

/**
 * The one main button of the booking screen (plan 2.14). Pure: it words what the server said the booking
 * needs (`status.phase`, `needsApproval`, `can`) and decides nothing itself. Every press goes to a service that checks again.
 */

export type StepKind = "check" | "recheck" | "request" | "approve" | "pay" | "link" | "replace" | "print";

export interface NextStep {
  kind: StepKind;
  label: string;
  /** The words while it runs. */
  busy: string;
  disabled?: boolean;
  /** A manager's own sale from the limit up: approving and paying are one press. */
  approveOwn?: boolean;
}

const CHECKING = "Checking price and seats";

/** A check that can still be used, by the page's clock. The server has the last word when a payment starts. */
export function checkIsLive(view: Pick<DeskFileView, "check">, now: number): boolean {
  return view.check !== null && Date.parse(view.check.expiresAt) > now;
}

/** The two ways to pay, the main one first. After an earlier link, a new link leads. */
export function waysToPay(view: DeskFileView, phase: DeskPhase): NextStep[] {
  const approveOwn = view.needsApproval && phase !== "approved";
  if (approveOwn && !view.can.approve) return [];
  const linkLeads = view.linkFirst && view.can.sendLink;
  const pay: NextStep = {
    kind: "pay",
    label: approveOwn ? "Approve and take payment by QR" : "Take payment by QR",
    busy: "Opening the payment page",
    approveOwn,
  };
  const linkName = view.linkFirst ? "new link" : "payment link";
  const link: NextStep = { kind: "link", label: approveOwn ? `Approve and send ${linkName}` : `Send ${linkName}`, busy: "Making the link", approveOwn };
  const ways: NextStep[] = [];
  if (view.can.takePayment) ways.push(pay);
  if (view.can.sendLink) ways.push(link);
  return linkLeads ? ways.reverse() : ways;
}

/** A new link in place of an open or ended one: the old one closes, the price is checked, and a manager approves in the same press. */
export function replaceStep(view: DeskFileView): NextStep | null {
  if (!view.can.sendLink) return null;
  const approveOwn = view.needsApproval && view.can.approve;
  return { kind: "replace", label: approveOwn ? "Approve and replace link" : "Replace link", busy: CHECKING, approveOwn };
}

/**
 * `phase` is the server's, or "draft" while the agent's own edit is not saved yet.
 * `live`: the price check can still be used. `rechecked`: this manager's fresh check of a request is done.
 */
export function nextSteps(view: DeskFileView, phase: DeskPhase, { live, rechecked }: { live: boolean; rechecked: boolean }): { main: NextStep | null; second: NextStep | null } {
  const only = (main: NextStep | null) => ({ main, second: null });
  const check = (label: string): NextStep => ({ kind: "check", label, busy: CHECKING, disabled: view.missing.length > 0 });
  switch (phase) {
    case "draft":
    case "refused":
      return only(view.can.edit ? check(view.check || view.refusal ? "Check price again" : "Check price") : null);
    case "priced":
    case "approved": {
      if (!live) return only(view.can.edit ? check("Check price again") : null);
      // An approval counts for the person who asks for it, so nobody asks who could not sell on it.
      if (phase === "priced" && view.needsApproval && !view.can.approve) return only(view.sellStop ? null : { kind: "request", label: "Send for approval", busy: "Sending" });
      const [main = null, second = null] = waysToPay(view, phase);
      return { main, second };
    }
    case "approval_requested":
      if (!view.can.approve) return only(null);
      if (!live || !rechecked) return only({ kind: "recheck", label: "Check again", busy: "Checking again" });
      return only({ kind: "approve", label: "Approve", busy: "Approving", disabled: Boolean(view.approval?.changes.length && !view.approval.changeReviewed) });
    case "awaiting":
      // No page to scan although the payment is open: the same press again asks for the same payment (lead ruling G19).
      return only(canRetryPage(view) ? { kind: "pay", label: "Try again", busy: "Opening the payment page" } : null);
    case "link_ended": {
      // A fresh check opens both ways to pay again, so nobody needs a new link just to pay by QR.
      const again = view.can.edit ? check("Check price again") : null;
      const replace = replaceStep(view);
      return replace ? { main: replace, second: again } : only(again);
    }
    case "link_changed":
      // Never with an approval in the same press: nobody has read the new total yet.
      if (view.can.sendLink) return only({ kind: "replace", label: "Check price for a new link", busy: CHECKING });
      return only(view.can.edit ? check("Check price again") : null);
    case "payment_ended":
    case "not_booked_released":
    case "not_booked_refunding":
    case "not_booked_refunded":
      return only(view.can.edit ? check("Check price again") : null);
    case "ticket_ready":
      return only(view.ticket?.documents.some((d) => d.kind !== "invoice") ? { kind: "print", label: "Print ticket", busy: "Opening the ticket" } : null);
    case "authorized":
    case "captured":
    case "external_wait":
    case "confirmed":
    case "cancel_waiting":
    case "attention":
    case "manual":
      return only(null);
  }
}

/**
 * The quiet way back from an approval (plan 2.8), beside the main button. A request is taken back by whoever may change the
 * booking; an approval only by a manager, who confirms it. `can.edit` is false while a payment or link is open: there the
 * way back is to cancel that.
 */
export function wayBack(view: DeskFileView, phase: DeskPhase): { label: string; busy: string; confirm: boolean } | null {
  if (!view.can.edit) return null;
  if (phase === "approval_requested") return { label: "Take back request", busy: "Taking it back", confirm: false };
  if (phase === "approved" && view.can.approve) return { label: "Withdraw approval", busy: "Withdrawing", confirm: true };
  return null;
}

/** An open QR payment without an address. The server allows the press only then; a page being closed is `payment_ended`. */
export function canRetryPage(view: DeskFileView): boolean {
  return view.payment?.kind === "qr" && !view.payment.url && view.check !== null && view.can.takePayment;
}

/* ------------------------------------------------------------------ polling */

const MINUTE = 60_000;

/** 5 s while something is waited for, 15 s after 2 minutes without a change, 30 s after 10 (plan 2.14). */
export function pollDelay(unchangedMs: number, base = 5_000): number {
  if (unchangedMs >= 10 * MINUTE) return Math.max(base, 30_000);
  if (unchangedMs >= 2 * MINUTE) return Math.max(base, 15_000);
  return base;
}

/** The pace of the booking list. */
const CLIENT_CAN_CANCEL_MS = 15_000;

/** Until its free time ends, which is never after the start, the client can cancel online, and the ticket on the screen is dead at once. */
function clientCanCancel({ status, check }: Pick<DeskFileView, "status" | "check">, now: number): boolean {
  return status.phase === "ticket_ready" && check !== null && !check.nonRefundableAfterConfirm && check.freeCancellationUntil !== null && now < Date.parse(check.freeCancellationUntil);
}

/**
 * When the open screen asks again, or null for not by itself. A ticket that is ready waits for nothing, but the booking
 * may still be cancelled elsewhere: every 15 s while the client can do it, then now and then until the activity is over.
 */
export function nextAskMs(view: AskedView, waiting: boolean, unchangedMs: number, now: number): number | null {
  const pace = usualAskMs(view, waiting, unchangedMs, now);
  return clientCanCancel(view, now) ? Math.min(pace ?? CLIENT_CAN_CANCEL_MS, CLIENT_CAN_CANCEL_MS) : pace;
}

type AskedView = Pick<DeskFileView, "draft" | "pollAfterMs" | "status" | "change" | "check">;

function usualAskMs(view: AskedView, waiting: boolean, unchangedMs: number, now: number): number | null {
  if (waiting) return pollDelay(unchangedMs, view.pollAfterMs || undefined);
  // Somebody waits for a manager's answer, whatever became of the booking.
  if (view.change?.open) return unchangedMs < 10 * MINUTE ? 30_000 : 2 * MINUTE;
  if (view.status.phase !== "ticket_ready") return null;
  const days = view.draft.lines.flatMap((l) => l.serviceDate ?? []).sort();
  return quietPollMs(unchangedMs, days.at(-1) ?? null, now);
}

/** Whole minutes to name in "No change for N minutes", or null while it is too early to say so. */
export function quietMinutes(unchangedMs: number): number | null {
  return unchangedMs >= 10 * MINUTE ? Math.floor(unchangedMs / MINUTE) : null;
}
