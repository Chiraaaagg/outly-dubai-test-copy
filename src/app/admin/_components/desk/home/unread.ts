"use client";

import { useSyncExternalStore } from "react";

/**
 * The unread count of the "Desk" nav item. The shell asks for it; the Desk list
 * reads it too, so a new request from a colleague refreshes the list without a
 * second poll.
 */
let count = 0;
const listeners = new Set<() => void>();

export function setDeskUnread(next: number) {
  if (next === count) return;
  count = next;
  listeners.forEach((l) => l());
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
}

export function useDeskUnread(): number {
  return useSyncExternalStore(subscribe, () => count, () => 0);
}
