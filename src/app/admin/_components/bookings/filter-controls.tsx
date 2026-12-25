"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Links of which one is on, as the inquiry queue draws its owner switch, at the full 44 px. */
export function PresetLinks({ label, items, className }: { label: string; items: { href: string; label: string; on: boolean }[]; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("flex w-full rounded-full bg-white ring-1 ring-ink-300 sm:inline-flex sm:w-auto", className)}>
      {items.map((o) => (
        <Link
          key={o.label}
          href={o.href}
          scroll={false}
          aria-current={o.on ? "true" : undefined}
          className={cn("flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full px-4 text-sm font-bold", o.on ? "bg-ink-900 text-white" : "text-ink-600 hover:bg-ink-100")}
        >
          {o.label}
        </Link>
      ))}
    </div>
  );
}

export const TEXT_LINK = "inline-flex min-h-11 items-center px-2 text-sm font-semibold text-ink-900 underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900";

/**
 * The filters a phone folds away (below 640 px). `set` is how many of them the address sets: the row is open when that is
 * not zero, and follows the address when it changes. Folded fields stay in the form, so nothing is lost on Search.
 */
export function useMoreFilters(set: number, controls: string) {
  const [open, setOpen] = useState(set > 0);
  const [seen, setSeen] = useState(set);
  if (seen !== set) {
    setSeen(set);
    setOpen(set > 0);
  }
  return {
    /** For everything behind the button. */
    folded: open ? "" : "max-sm:hidden",
    button: (
      <Button type="button" variant="outline" className="w-full sm:hidden" aria-expanded={open} aria-controls={controls} onClick={() => setOpen(!open)}>
        More filters{set ? ` (${set})` : ""}
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4", open && "rotate-180")} />
      </Button>
    ),
  };
}
