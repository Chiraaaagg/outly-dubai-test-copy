import type { PayLinkState, PayLinkSummary, PayLinkView } from "@/lib/pay-link";
import { quietPollMs } from "@/lib/quiet-poll";
import type { PayReturn } from "./pay-token";

/** Texts and rules of the payment page, without React. */

/** Every state except `open` and an unfinished `paying`, which show the pay button instead. */
export const PAY_STATE_TEXT: Record<Exclude<PayLinkState, "open">, { title: string; body: string }> = {
  // Back from the payment page before its report reached us.
  paying: { title: "Checking your payment", body: "This can take a minute. You don't need to pay again." },
  // True for a card that is approved and for one that is charged: this state covers both.
  paid: { title: "Finishing your booking", body: "Your payment is approved and we're confirming your booking." },
  booked: { title: "You're booked", body: "We'll send your ticket in our WhatsApp chat." },
  ticket_ready: { title: "You're booked", body: "Your ticket is ready. We'll send it in our WhatsApp chat." },
  cancelling: {
    title: "Your cancellation is in progress",
    body: "The operator has to confirm it first. If a refund is due, it starts after that. Message us if you have a question.",
  },
  cancel_checking: {
    title: "We're checking your cancellation",
    body: "The operator hasn't confirmed it yet. If you have a ticket, please don't use it. If a refund is due, it starts once they confirm. Message us if you have a question.",
  },
  not_booked_released: {
    title: "We couldn't book it",
    body: "Your card wasn't charged; the hold will drop off. Message us if you still want to book.",
  },
  not_booked_refunded: {
    title: "We couldn't confirm your booking",
    body: "We've started your full refund. Message us if you still want to book.",
  },
  // Never "full": a cancellation after the free window gives back a part. The amount is told in the chat.
  cancelled_refunding: {
    title: "Your booking is cancelled",
    body: "We've started your refund. Message us if you have a question.",
  },
  // No refund is promised: a person decides.
  cancelled: {
    title: "Your booking is cancelled",
    body: "If you have a ticket, please don't use it. Our team is checking if a refund is due. Message us if you have a question.",
  },
  cancelled_returning: {
    title: "Your booking is cancelled",
    body: "You get back what the operator returns to us. If you have a ticket, please don't use it. Message us if you have a question.",
  },
  cancelled_no_refund: {
    title: "Your booking is cancelled",
    body: "The operator returned nothing to us, so no refund is due for this booking. If you have a ticket, please don't use it. Message us if you have a question.",
  },
  ended: { title: "This link has ended", body: "Message us for a new one." },
  replaced: { title: "This link was replaced", body: "Use the latest one in our chat." },
  changed: { title: "Something changed since we sent this", body: "We'll send you a new link. Nothing was charged." },
  unavailable: {
    title: "This link doesn't work",
    body: "Check that you opened the whole link from our chat, or message us for a new one.",
  },
};

/** The words for a state. After a refused cancellation the client first reads that the booking stands. */
export function payStateText(view: Pick<PayLinkView, "cancelRefused"> & { state: keyof typeof PAY_STATE_TEXT }): { title: string; body: string } {
  const text = PAY_STATE_TEXT[view.state];
  return view.cancelRefused ? { ...text, body: `The operator did not accept the cancellation, so your booking stands. ${text.body}` } : text;
}

/** Back from the payment page in a tab that doesn't hold the link. */
export const PAY_RETURNED_TEXT = {
  title: "You can close this page",
  body: "If you've paid, we're booking it now. Your ticket comes in our WhatsApp chat.",
  more: "Not paid yet? Open the link in our chat again.",
};

/** True while the client may press the pay button. After a success return we wait for the server instead. */
export function canPay(state: PayLinkState, returned: PayReturn | null): boolean {
  return state === "open" || (state === "paying" && returned !== "success");
}

/** These change by themselves, so the page asks again. All others are final or wait for the client. */
export function refreshesItself(state: PayLinkState): boolean {
  return state === "paying" || state === "paid" || state === "booked" || state === "cancelling" || state === "cancel_checking";
}

function isSummary(v: unknown): v is PayLinkSummary {
  const s = v as Partial<PayLinkSummary> | null | undefined;
  return Boolean(s && typeof s === "object" && typeof s.activity === "string" && Array.isArray(s.lines) && Number.isSafeInteger(s.totalMinor));
}

/** A malformed answer never renders as a state. A state with a pay button must say what is being paid for. */
export function isPayLinkView(v: unknown): v is PayLinkView {
  const o = v as Partial<PayLinkView> | null | undefined;
  if (!o || typeof o !== "object" || typeof o.state !== "string") return false;
  if (o.state !== "open" && !Object.hasOwn(PAY_STATE_TEXT, o.state)) return false;
  return isSummary(o.summary) || (o.summary === null && o.state !== "open" && o.state !== "paying");
}

/** "Fri 25 Dec, 18:00" in Dubai. A value that is not a time is shown as it came. */
export function dubaiDayTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", ...o }).format(at);
  return `${part({ weekday: "short" })} ${part({ day: "numeric" })} ${part({ month: "short" })}, ${part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

/* ------------------------------------------------------------------ refresh */

const DELAYS_S = [3, 3, 5, 5, 8, 12, 20, 30, 60];
const MIN_GAP_MS = 3_000;

/** Quick at first, then slower, at most once a minute. */
export function refreshDelayMs(round: number): number {
  return (DELAYS_S[Math.min(round, DELAYS_S.length - 1)] ?? 60) * 1000;
}

/** A booking with its ticket waits for nothing, but it may still be cancelled: the open page looks now and then. */
export function watchBooked(refresh: () => Promise<boolean>, lastDay: string | null, doc: VisibilityTarget = document): (() => void) | undefined {
  const since = Date.now();
  const delay = () => quietPollMs(Date.now() - since, lastDay, Date.now());
  // Over: not even on a return to the tab.
  return delay() === null ? undefined : refreshWhileVisible(refresh, doc, delay);
}

type VisibilityTarget = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/**
 * Runs `refresh` again and again until stopped. Nothing runs while the tab is
 * hidden; it runs soon after the tab comes back. `refresh` says whether it got
 * an answer: without one the page backs off faster. A null delay means not
 * again by itself.
 */
export function refreshWhileVisible(refresh: () => Promise<boolean>, doc: VisibilityTarget = document, delayMs: (round: number) => number | null = refreshDelayMs): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let round = 0;
  let last = Date.now();
  let running = false;
  let stopped = false;

  const plan = (delay: number | null) => {
    clearTimeout(timer);
    if (delay !== null && !stopped && !running && doc.visibilityState !== "hidden") timer = setTimeout(run, delay);
  };
  const run = async () => {
    running = true;
    const answered = await refresh();
    running = false;
    last = Date.now();
    round += answered ? 1 : 3;
    plan(delayMs(round));
  };
  const onVisibility = () => plan(Math.max(0, MIN_GAP_MS - (Date.now() - last)));

  doc.addEventListener("visibilitychange", onVisibility);
  plan(delayMs(0));
  return () => {
    stopped = true;
    clearTimeout(timer);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
