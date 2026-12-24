/** Focus goes to `target` only when the focused control left the page. A person who moved on keeps their place. */
export function focusIfLost(target: HTMLElement | null): void {
  const at = document.activeElement;
  if (!at || at === document.body) target?.focus();
}
