import "server-only";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { PayLinkCodeResult } from "@/lib/pay-link";
import { isAppError } from "@/server/lib/errors";
import { parseJson } from "@/server/lib/http";
import { log } from "@/server/lib/logger";
import type { RateBudget } from "@/server/lib/guards";
import { TICKET_HEADERS } from "../tickets/shared";

/**
 * Shared pieces of the payment link's routes (plan 31 §2.26).
 *
 * The page is `<site>/pay#<token>`. The token sits in the fragment, so it never
 * reaches the server in an address; the page posts it in the body. No route
 * here has a GET, sets a cookie, or puts the token into a log, an error, a
 * redirect or anything sent to the payment company. It opens these four routes
 * and nothing else: ticket access has its own table, token and cookie.
 *
 * Any string is taken as a token and answered like an unknown one, so the
 * shape of a real token is not given away by a different error.
 */
export const PAY_HEADERS: Readonly<Record<string, string>> = Object.freeze({ ...TICKET_HEADERS });

/** PROVISIONAL per-IP budgets. The page re-reads its state while a payment is open, so `view` is the generous one. */
export const PAY_VIEW_RATE: RateBudget = { limit: 60, windowSeconds: 60 };
export const PAY_START_RATE: RateBudget = { limit: 30, windowSeconds: 600 };
export const PAY_CODE_RATE: RateBudget = { limit: 20, windowSeconds: 900 };

const token = z.string().max(1024);
const tokenBody = z.strictObject({ token });
const codeBody = z.strictObject({ token, code: z.string().max(32) });

export async function readTokenBody(req: NextRequest) {
  return parseJson(req, tokenBody, { maxBytes: 2048 });
}

export async function readCodeBody(req: NextRequest) {
  return parseJson(req, codeBody, { maxBytes: 2048 });
}

/** Desk codes and rate limits as the page's four words; anything else is logged by code only. */
export function codeFailure(e: unknown, step: "send" | "check"): PayLinkCodeResult {
  const code = isAppError(e) ? (e.code as string) : "internal";
  if (code === "code_wrong") return { ok: false, reason: "wrong" };
  if (code === "code_expired") return { ok: false, reason: "expired" };
  if (code === "resend_limit" || code === "RATE_LIMITED") return { ok: false, reason: "limit" };
  log.warn("pay_link.code_failed", { step, errorCode: code, error: isAppError(e) ? undefined : e });
  return { ok: false, reason: "unavailable" };
}
