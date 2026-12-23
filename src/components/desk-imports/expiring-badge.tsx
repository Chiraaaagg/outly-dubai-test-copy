/*
 * Expiring Badge, imported from 21st.dev.
 * Author: dhxwhy. Source: https://21st.dev/@dhxwhy/components/expiring-badge (demo id 44855), retrieved 23 Dec 2026.
 * Licence: 21st.dev, owner's Pro licence.
 * Kept: the pill whose rim empties with the time left, the ok, warn, danger and expired phases.
 * Edits: colours mapped to OUTLYY tokens; the rolling digits, width morph, per-frame rim and hover tooltip left out, because staff see
 * this all day and the number itself must stay calm; the rim moves once a second. Not focusable: it is text, not a control.
 * Its own live region left out: the page has one, which says 2 minutes, 1 minute and the end.
 */
"use client";

import * as React from "react";
import { CircleOff, Clock } from "lucide-react";
import { cn } from "@/lib/utils";

export type ExpiringBadgePhase = "ok" | "warn" | "danger" | "expired";

const COLOR: Record<ExpiringBadgePhase, string> = {
  ok: "var(--color-ink-700)",
  warn: "var(--color-warning)",
  danger: "var(--color-danger)",
  expired: "var(--color-ink-500)",
};
const SURFACE: Record<ExpiringBadgePhase, string> = {
  ok: "bg-paper text-ink-900",
  warn: "bg-[var(--color-warning-bg)] text-[var(--color-warning)]",
  danger: "bg-[var(--color-danger-bg)] text-[var(--color-danger)]",
  expired: "bg-ink-100 text-ink-700",
};

const RIM_INSET = -0.75;

/** Stadium outline centred `inset` px inside the box (negative = outside), starting at the top centre and running clockwise. */
export function rimPath(width: number, height: number, inset = RIM_INSET) {
  const x0 = inset;
  const y0 = inset;
  const x1 = width - inset;
  const y1 = height - inset;
  const r = Math.max(0.5, (y1 - y0) / 2);
  const cx = (x0 + x1) / 2;
  return `M ${cx} ${y0} H ${x1 - r} A ${r} ${r} 0 0 1 ${x1 - r} ${y1} H ${x0 + r} A ${r} ${r} 0 0 1 ${x0 + r} ${y0} Z`;
}

export function ExpiringBadge({
  startedAt,
  expiresAt,
  now,
  label,
  expiredLabel = "Expired",
  warnAt = 0.2,
  dangerAt = 0.1,
  className,
}: {
  startedAt: number;
  expiresAt: number;
  /** The page's clock, in epoch ms. */
  now: number;
  label: (msLeft: number) => string;
  expiredLabel?: string;
  warnAt?: number;
  dangerAt?: number;
  className?: string;
}) {
  const left = Math.max(0, expiresAt - now);
  const expired = left === 0;
  const fraction = Math.min(1, left / Math.max(1, expiresAt - startedAt));
  const phase: ExpiringBadgePhase = expired ? "expired" : fraction <= dangerAt ? "danger" : fraction <= warnAt ? "warn" : "ok";

  const rootRef = React.useRef<HTMLSpanElement>(null);
  const [box, setBox] = React.useState({ width: 0, height: 0 });
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const measure = () => setBox({ width: root.offsetWidth, height: root.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const d = box.width > 0 ? rimPath(box.width, box.height) : "";
  const Icon = expired ? CircleOff : Clock;
  return (
    <span ref={rootRef} data-slot="expiring-badge" data-phase={phase} className={cn("relative inline-flex shrink-0 rounded-full align-middle", className)}>
      <span className={cn("inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold tnum", SURFACE[phase])}>
        <Icon aria-hidden="true" className="size-3 shrink-0" style={{ color: COLOR[phase] }} />
        {expired ? expiredLabel : label(left)}
      </span>
      {d && !expired ? (
        <svg aria-hidden="true" viewBox={`0 0 ${box.width} ${box.height}`} className="pointer-events-none absolute inset-0 size-full overflow-visible">
          <path d={d} pathLength={1} fill="none" stroke="var(--color-ink-200)" strokeWidth={1.5} />
          <path d={d} pathLength={1} fill="none" stroke={COLOR[phase]} strokeWidth={1.5} strokeDasharray="1 1" strokeDashoffset={1 - fraction} />
        </svg>
      ) : null}
    </span>
  );
}
