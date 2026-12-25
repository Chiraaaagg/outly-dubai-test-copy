"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { revealScrollLeft } from "@/components/ui/nav-tabs";
import { cn } from "@/lib/utils";

export interface QueueTab {
  key: string;
  label: string;
  href: string;
  count: number;
  current: boolean;
  /** The count stands out. */
  strong?: boolean;
}

/** The queue links of the Bookings page. Six do not fit a phone, so the open one scrolls into view. */
export function QueueTabs({ tabs }: { tabs: QueueTab[] }) {
  const nav = useRef<HTMLElement>(null);
  const current = tabs.find((t) => t.current)?.key;
  useEffect(() => {
    const row = nav.current;
    const el = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !el) return;
    const target = revealScrollLeft({ left: el.offsetLeft, width: el.offsetWidth }, { scrollLeft: row.scrollLeft, width: row.clientWidth });
    if (target !== null) row.scrollLeft = target;
  }, [current]);
  return (
    <nav ref={nav} aria-label="Queue" className="no-scrollbar relative -mx-1 flex gap-1 overflow-x-auto border-b border-ink-200 px-1">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.current ? "page" : undefined}
          className={cn(
            "-mb-px flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-bold transition-colors",
            t.current ? "border-sun-500 text-ink-900" : "border-transparent text-ink-500 hover:text-ink-800",
          )}
        >
          {t.label}
          {t.count > 0 && <span className={cn("rounded-full px-1.5 py-0.5 text-2xs tnum", t.strong ? "bg-sun-100 text-sun-800" : "bg-ink-100 text-ink-600")}>{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}
