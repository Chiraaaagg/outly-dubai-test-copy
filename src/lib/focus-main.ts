/**
 * The last place focus can go when the control that held it leaves the page
 * and nothing closer is left: the main content (`<main id="main">` in the
 * root layout), never `<body>`. `<main>` is not focusable by default, so it
 * gets `tabindex="-1"`: a script can focus it, and it adds no tab stop.
 *
 * Used by the undo pill, the saved list and the active-filter row
 * (independent review of Batch 2, S-1, S-2, S-7).
 */
export type FocusMainDoc = Pick<Document, "getElementById">;

export function focusMain(doc: FocusMainDoc = document): void {
  const main = doc.getElementById("main");
  if (!main) return;
  if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
  main.focus();
}

/** Focus `el` when it is still on the page and drawn; otherwise the main content. */
export function focusOrMain(el: HTMLElement | null | undefined, doc: FocusMainDoc = document): void {
  if (el && el.isConnected && el.getClientRects().length > 0) {
    el.focus();
    return;
  }
  focusMain(doc);
}
