import type { ActionResult } from "@/app/admin/_actions/result";

/**
 * A Desk server action as the screen uses it: always an answer, never a throw.
 * The action itself catches what the server refuses; this covers the request
 * that never arrived (no network, a deploy in between).
 */
export async function reach<T>(call: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, code: "unreachable", message: "Could not reach the Desk.", recovery: "Check the connection and try again." };
  }
}

type Refusal = Extract<ActionResult<unknown>, { ok: false }>;

/** The refusal in one line: what happened, then what to do. */
export function refusalText(r: Refusal): string {
  const end = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
  return r.recovery ? `${end(r.message)} ${end(r.recovery)}` : end(r.message);
}

/**
 * Pressed controls are switched off while they work, and a switched-off control
 * loses the focus. Call this before the work starts, and the returned function
 * when it failed: focus goes back to the control, unless the person moved on.
 */
export function holdFocus(): () => void {
  const from = document.activeElement;
  // After React has switched the control on again.
  return () =>
    void window.setTimeout(() => {
      if (document.activeElement === document.body && from instanceof HTMLElement) from.focus();
    }, 50);
}
