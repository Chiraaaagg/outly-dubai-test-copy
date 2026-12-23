import { tokenFromHash } from "@/app/t/token";

/**
 * How the payment page gets its token (`/pay#<token>`). The fragment never
 * reaches a server, a log or a referrer. It is moved to `sessionStorage`, so
 * the same tab still has it after the trip to the payment page, and removed
 * from the address bar at once. After that it only travels in a POST body
 * (pay-api.ts).
 */
export const PAY_TOKEN_KEY = "outlyy.pay.link";

/** The `?result=` hint on the way back from the payment page. Only a hint: the server says what happened. */
export type PayReturn = "success" | "cancel";

export interface PayArrival {
  token: string | null;
  returned: PayReturn | null;
}

/** Tokens end in a letter or digit, so punctuation a chat stuck to the end of the link is dropped. */
export function payTokenFromHash(hash: string): string | null {
  return tokenFromHash(hash.replace(/[^A-Za-z0-9]+$/, ""));
}

export function payReturnFrom(search: string): PayReturn | null {
  const result = new URLSearchParams(search).get("result");
  return result === "success" || result === "cancel" ? result : null;
}

/** Storage can be blocked (private mode, strict settings). The page then works from memory until it is left. */
function stored(win: Window, write?: string | null): string | null {
  try {
    if (write === undefined) return payTokenFromHash(win.sessionStorage.getItem(PAY_TOKEN_KEY) ?? "");
    if (write === null) win.sessionStorage.removeItem(PAY_TOKEN_KEY);
    else win.sessionStorage.setItem(PAY_TOKEN_KEY, write);
  } catch {
    // Nothing to do: see above.
  }
  return null;
}

export function readPayArrival(win: Window): PayArrival {
  const { hash, pathname, search } = win.location;
  if (!hash) return { token: stored(win), returned: payReturnFrom(search) };
  // A link was opened: it replaces whatever this tab held, and an older `?result=` does not belong to it.
  // A damaged link clears the old token too, so the page never shows another booking instead.
  const token = payTokenFromHash(hash);
  stored(win, token);
  win.history.replaceState(win.history.state, "", pathname);
  return { token, returned: null };
}
