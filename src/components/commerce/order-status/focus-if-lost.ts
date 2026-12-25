/**
 * Focus goes to `target` only when nothing on the page holds it: the focused control left the page, or a mouse user never
 * focused one. A person who moved on keeps their place. `preventScroll`: for a change nobody pressed for, so the page does
 * not move away from what is being read.
 */
export function focusIfLost(target: HTMLElement | null, options?: FocusOptions): void {
  const at = document.activeElement;
  if (!at || at === document.body) target?.focus(options);
}
