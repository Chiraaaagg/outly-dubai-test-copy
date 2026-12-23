import "server-only";
import { AppError, isAppError, type ErrorCode } from "../lib/errors";
import { DESK_REFUSALS, type DeskRefusalCode } from "./contracts";

/**
 * The one way a Desk service says no (contracts.ts, `DESK_REFUSALS`). The error's `code`
 * is the Desk code and its message is the text staff read, so an action result carries
 * both without a second table.
 */

/** Anything not listed is 409: the request was understood, the booking's state says no. */
const STATUS: Partial<Record<DeskRefusalCode, number>> = {
  file_not_found: 404,
  not_your_file: 403,
  not_pilot_user: 403,
  desk_off: 503,
  links_off: 503,
  limits_missing: 503,
  read_budget: 503,
  supplier_unavailable: 503,
  supplier_paused: 503,
  queue_busy: 503,
  payment_page_unavailable: 503,
  code_wrong: 422,
  code_expired: 422,
  draft_incomplete: 422,
  resend_limit: 429,
};

/** The same press may work in a moment, with nothing changed by a person. */
const RETRYABLE: ReadonlySet<DeskRefusalCode> = new Set(["read_budget", "supplier_unavailable", "queue_busy", "payment_page_unavailable", "payment_unsettled"]);

/** Builds the error; the caller throws it: `throw deskRefusal("payment_open")`. Never put cost or client data in `details`. */
export function deskRefusal(code: DeskRefusalCode, details?: Record<string, unknown>): AppError {
  return new AppError({
    status: STATUS[code] ?? 409,
    // Desk codes are not part of the public `ErrorCode` list: they never leave the console.
    code: code as unknown as ErrorCode,
    message: DESK_REFUSALS[code],
    retryable: RETRYABLE.has(code),
    details,
  });
}

/** The Desk code of an error, or null when it is not a Desk refusal. */
export function deskRefusalCode(err: unknown): DeskRefusalCode | null {
  if (!isAppError(err)) return null;
  const code = err.code as string;
  return Object.hasOwn(DESK_REFUSALS, code) ? (code as DeskRefusalCode) : null;
}

export function isDeskRefusal(err: unknown, code?: DeskRefusalCode): err is AppError {
  const found = deskRefusalCode(err);
  return found !== null && (code === undefined || found === code);
}
