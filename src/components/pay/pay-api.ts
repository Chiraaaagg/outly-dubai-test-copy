import { mocksAllowed } from "@/lib/api/client";
import { payPageUrl } from "@/lib/checkout-gate";
import { PAY_API, PAY_LINK_REFUSAL_TEXT, type PayLinkCodeResult, type PayLinkRefusal, type PayLinkView } from "@/lib/pay-link";
import { isPayLinkView } from "./pay-state";

/**
 * The payment page's four calls. The token is only ever in the POST body.
 * No analytics is imported here, and nothing throws: every answer is a value
 * the page can show.
 */

const READ_TIMEOUT_MS = 20_000;
/** The press checks the price and seats first, which can be slow: a little longer than the route may run (60 s). */
const START_TIMEOUT_MS = 65_000;

async function post(path: string, body: Record<string, string>, timeoutMs = READ_TIMEOUT_MS): Promise<{ status: number; body: unknown } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export type PayViewReply = { ok: true; view: PayLinkView } | { ok: false; busy: boolean };

export async function fetchPayView(token: string): Promise<PayViewReply> {
  const r = await post(PAY_API.view, { token });
  if (r && isPayLinkView(r.body)) return { ok: true, view: r.body };
  if (r?.status === 404 || r?.status === 400) return { ok: true, view: { state: "unavailable", summary: null, reference: null, email: null } };
  return { ok: false, busy: r?.status === 429 };
}

export type PayStartReply = { kind: "redirect"; url: string } | { kind: "refused"; text: string | null; view: PayLinkView | null };

export const PAY_UNREACHABLE_TEXT = "We couldn't reach OUTLYY. Check your connection and try again.";

async function start(token: string): Promise<PayStartReply> {
  const r = await post(PAY_API.start, { token }, START_TIMEOUT_MS);
  if (!r) return { kind: "refused", text: PAY_UNREACHABLE_TEXT, view: null };
  const body = r.body as { ok?: unknown; redirectUrl?: unknown; reason?: unknown; view?: unknown } | null;
  if (body?.ok === true && typeof body.redirectUrl === "string") {
    // A production build only ever opens Stripe's own page (checkout-gate.ts).
    const url = payPageUrl(body.redirectUrl, { production: !mocksAllowed() });
    return url ? { kind: "redirect", url } : { kind: "refused", text: PAY_LINK_REFUSAL_TEXT.cannot_pay_now, view: null };
  }
  const sent = body?.view;
  const view = isPayLinkView(sent) ? sent : null;
  // "state" needs no sentence of its own: the new state's text says it.
  if (body?.reason === "state" && view) return { kind: "refused", text: null, view };
  const known = Object.hasOwn(PAY_LINK_REFUSAL_TEXT, String(body?.reason));
  const reason = known ? (body?.reason as Exclude<PayLinkRefusal, "state">) : "try_again";
  return { kind: "refused", text: PAY_LINK_REFUSAL_TEXT[reason], view };
}

const starting = new Map<string, Promise<PayStartReply>>();

/** One request per link at a time: a second press while the first is on its way gets the same answer. */
export function startPayment(token: string): Promise<PayStartReply> {
  const running = starting.get(token);
  if (running) return running;
  const next = start(token).finally(() => starting.delete(token));
  starting.set(token, next);
  return next;
}

export type PayCodeReply = PayLinkCodeResult | { ok: false; reason: "failed" };

function codeReply(r: { status: number; body: unknown } | null): PayCodeReply {
  const body = r?.body as { ok?: unknown; reason?: unknown } | null | undefined;
  if (body?.ok === true) return { ok: true };
  if (r?.status === 429) return { ok: false, reason: "limit" };
  const reason = body?.reason;
  return { ok: false, reason: reason === "wrong" || reason === "expired" || reason === "limit" || reason === "unavailable" ? reason : "failed" };
}

export const sendEmailCode = async (token: string): Promise<PayCodeReply> => codeReply(await post(PAY_API.sendCode, { token }));
export const checkEmailCode = async (token: string, code: string): Promise<PayCodeReply> => codeReply(await post(PAY_API.checkCode, { token, code }));
