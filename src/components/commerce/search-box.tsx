"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Clock3, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { focusLeaves, isListKey, moveActive, resultAnnouncement } from "@/components/ui/combobox-logic";
import { Amount } from "./price";
import { track } from "@/lib/analytics";
import { POPULAR_SEARCHES, suggest, type Suggestion } from "@/lib/search";
import { useSlimCatalog } from "@/lib/catalog/client";
import { cn } from "@/lib/utils";

const RECENT_KEY = "outlyy.recent-searches.v1";

function readRecent(): string[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

function pushRecent(q: string) {
  if (!q.trim()) return;
  const next = [q, ...readRecent().filter((r) => r !== q)].slice(0, 5);
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/* ---------------------------------------------------------------------------
 * Header search — combobox with suggestions, recent and suggested searches
 *
 * WAI-ARIA 1.2 editable combobox with a listbox popup (frontend review FR-51,
 * audit A19; build plan 11, B6-1), on the keyboard rules of ui/combobox
 * (combobox-logic.ts). Focus stays in the field; the highlighted row is named
 * by `aria-activedescendant`. The listbox holds only groups of options: the
 * recent searches and the suggestions are all `role="option"` rows, and the
 * "nothing matches" line with its link sits beside the listbox. Ids come from
 * `useId`, so the two copies in the header (desktop row and mobile menu) never
 * share one. One polite live region says how many rows there are.
 * ------------------------------------------------------------------------ */

/** One row of the header search list: a recent search (submitted again) or a suggestion (a link). */
export type HeaderSearchItem =
  | { kind: "recent"; label: string }
  | { kind: "suggestion"; suggestion: Suggestion; position: number };

/** The rows in list order: the recent searches first while the field is empty, then the suggestions. */
export function headerSearchItems(q: string, recent: readonly string[], suggestions: readonly Suggestion[]): HeaderSearchItem[] {
  const rows: HeaderSearchItem[] = q.trim() ? [] : recent.map((label) => ({ kind: "recent" as const, label }));
  suggestions.forEach((suggestion, position) => rows.push({ kind: "suggestion", suggestion, position }));
  return rows;
}

/**
 * The highlighted row after a key in the open list; -1 is the field itself.
 * Down from the field goes to the first row and Up from the first row back to
 * the field, so Enter then submits what was typed; Up from the field goes to
 * the last row. Home, End and the page keys move the highlight while a row is
 * highlighted, and otherwise stay with the text caret (WAI-ARIA 1.2 combobox).
 * `null`: the key is not the list's.
 */
export function headerSearchMove(key: string, active: number, count: number): number | null {
  if (!isListKey(key) || count <= 0) return null;
  const at = Math.min(active, count - 1);
  if (key === "ArrowUp") return at < 0 ? count - 1 : at - 1;
  if (key === "ArrowDown") return moveActive(key, at, count);
  return at < 0 ? null : moveActive(key, at, count);
}

/** What the polite live region says while the list is open. */
export function headerSearchAnnouncement(q: string, count: number): string {
  if (q.trim()) return resultAnnouncement(count, count, { one: "suggestion", many: "suggestions" });
  return count === 1 ? "1 suggestion" : `${count} suggestions`;
}

export function HeaderSearch({
  className,
  defaultOpen = false,
}: {
  className?: string;
  /** Starts open (tests and previews). */
  defaultOpen?: boolean;
}) {
  const router = useRouter();
  const { activities: catalogue } = useSlimCatalog();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(defaultOpen);
  const [recent, setRecent] = useState<string[]>([]);
  const [active, setActive] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // One id base per copy: the header draws this field twice (desktop bar and the phone row under the bar).
  const uid = `hs${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const listId = `${uid}-list`;
  const optionId = (i: number) => `${uid}-opt-${i}`;

  useEffect(() => setRecent(readRecent()), []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setActive(-1);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const suggestions: Suggestion[] = q.trim() ? suggest(q, 7, catalogue) : POPULAR_SEARCHES;
  const items = headerSearchItems(q, recent, suggestions);
  const current = open && active >= 0 && active < items.length ? active : -1;
  const recentRows = items.filter((it) => it.kind === "recent").length;

  // Keep the highlighted row in view as the keys move it.
  useEffect(() => {
    if (current < 0) return;
    document.getElementById(`${uid}-opt-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [current, uid]);

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  const submit = (value = q) => {
    if (!value.trim()) return;
    pushRecent(value);
    setRecent(readRecent());
    close();
    track("search_submitted", { filters: value, result_count: suggest(value, 7, catalogue).length });
    router.push(`/search?q=${encodeURIComponent(value)}`);
  };

  const choose = (item: HeaderSearchItem) => {
    if (item.kind === "recent") {
      submit(item.label);
      return;
    }
    track("search_suggestion_selected", { filters: item.suggestion.label });
    router.push(item.suggestion.href);
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      // First Escape closes the list, the next clears the field (WAI-ARIA 1.2). With nothing
      // left to do it reaches the page, so a menu around the field can close.
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (q) {
        e.preventDefault();
        e.stopPropagation();
        setQ("");
        setActive(-1);
      }
      return;
    }
    if (e.key === "Enter") {
      if (current >= 0 && items[current]) {
        e.preventDefault();
        choose(items[current]);
      } else {
        submit();
      }
      return;
    }
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    const next = headerSearchMove(e.key, current, items.length);
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  };

  const rowClass = (i: number) =>
    cn(
      "flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-shell",
      // The active row needs a mark of its own: bg-shell on paper is about 1.1:1 (review N S-4).
      i === current && "bg-shell outline-solid outline-2 -outline-offset-2 outline-ink-800",
    );

  const renderRow = (item: HeaderSearchItem, i: number) => {
    if (item.kind === "recent") {
      return (
        <div
          key={`recent-${item.label}`}
          id={optionId(i)}
          role="option"
          aria-selected={i === current}
          onClick={() => submit(item.label)}
          className={rowClass(i)}
        >
          <span className="min-w-0 font-medium text-ink-800">{item.label}</span>
        </div>
      );
    }
    const s = item.suggestion;
    return (
      <Link
        key={s.href + s.label}
        id={optionId(i)}
        href={s.href}
        role="option"
        aria-selected={i === current}
        // Not in the tab order: focus stays in the field and the highlight moves (aria-activedescendant).
        tabIndex={-1}
        onClick={() => {
          track("search_suggestion_selected", { filters: s.label, position: item.position });
          close();
        }}
        className={rowClass(i)}
      >
        <span className="min-w-0 font-semibold text-ink-900">{s.label}</span>
        <span className="shrink-0 text-xs text-ink-500">
          {s.sub}
          {/* Every currency in the HTML, CSS shows the visitor's one (FR-24). */}
          {s.price && (
            <>
              {" · from "}
              <Amount money={s.price} />
            </>
          )}
        </span>
      </Link>
    );
  };

  return (
    <div
      ref={wrapRef}
      role="search"
      className={cn("relative", className)}
      // Close when focus leaves the whole field; Tab to the clear button or the "browse everything" link keeps it open.
      onBlur={(e) => {
        if (open && focusLeaves(wrapRef.current, e.relatedTarget)) close();
      }}
    >
      <div className="flex items-center gap-2 rounded-full border border-ink-200 bg-paper px-3.5 shadow-[var(--shadow-soft)] focus-within:border-ink-900 focus-within:ring-[3px] focus-within:ring-ink-800">
        <Search className="h-[1.15rem] w-[1.15rem] shrink-0 text-ink-400" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={open && items.length > 0}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          aria-label="Search Dubai experiences"
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Desert safari, Burj Khalifa, dhow cruise…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => {
            setOpen(true);
            track("search_started", { page_type: "header" });
          }}
          onClick={() => {
            if (!open) setOpen(true);
          }}
          onKeyDown={onKeyDown}
          // 16px at every width, so iOS does not zoom the page on focus. The browser's own
          // clear "x" is hidden: the field has its own Clear button.
          className="min-h-11 w-full bg-transparent text-base outline-none placeholder:text-ink-500 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {q && (
          <button
            type="button"
            // A press keeps focus in the field; the click clears it.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQ("");
              setActive(-1);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="-mr-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Always mounted and empty while closed, so the first count after opening is announced. */}
      <p role="status" aria-live="polite" className="sr-only">
        {open ? headerSearchAnnouncement(q, items.length) : ""}
      </p>

      {open && (
        <div
          className="absolute inset-x-0 top-[calc(100%+0.5rem)] z-50 max-h-[70vh] overflow-y-auto overscroll-contain rounded-[var(--radius-card)] border border-ink-200 bg-paper p-2 shadow-[var(--shadow-pop)]"
          // A press anywhere in the list keeps focus in the field; the click still lands.
          onMouseDown={(e) => e.preventDefault()}
        >
          {/* The listbox stays mounted while open (empty when nothing matches) so aria-controls resolves. */}
          <div id={listId} role="listbox" aria-label="Search suggestions">
            {recentRows > 0 && (
              <Group label="Recent searches" icon={<Clock3 className="h-3.5 w-3.5" />}>
                {items.slice(0, recentRows).map((it, i) => renderRow(it, i))}
              </Group>
            )}
            {items.length > recentRows && (
              <Group label={q.trim() ? "Experiences" : "Try a search"} icon={<Search className="h-3.5 w-3.5" />}>
                {items.slice(recentRows).map((it, i) => renderRow(it, recentRows + i))}
              </Group>
            )}
          </div>

          {suggestions.length === 0 && (
            <p className="px-3 py-4 text-sm text-ink-500">
              Nothing matches “{q}”. Try “desert safari”, “Burj Khalifa” or{" "}
              <Link href="/search" onClick={close} className="relative font-bold text-sun-700 underline after:absolute after:-inset-x-2 after:-inset-y-3 after:content-['']">
                browse everything
              </Link>
              .
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** A labelled group of options inside the listbox; the visible heading is drawn for sight only (the group carries the name). */
function Group({
  label,
  icon,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="mb-1 last:mb-0">
      <div aria-hidden="true" className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-extrabold uppercase tracking-[0.12em] text-ink-500">
        {icon}
        {label}
      </div>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Hero search — one text field and a 48px submit (frontend review 140, FR-4;
 * build plan 11, B5-0; preview spec P01). The results page reads `q`; it
 * never read the date and guests the old hero collected, so they are gone.
 *
 * A plain GET form to /search, so it works before any script loads. With
 * script, the submit is tracked and handed to the router. An empty field
 * opens the full list.
 * ------------------------------------------------------------------------ */

export function HeroSearch({
  className,
  placeholder = "Search Burj Khalifa, desert safari, cruise…",
}: {
  className?: string;
  placeholder?: string;
}) {
  const router = useRouter();
  const id = useId();
  const [q, setQ] = useState("");

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = q.trim();
    track("search_submitted", { page_type: "hero", filters: value });
    router.push(value ? `/search?q=${encodeURIComponent(value)}` : "/search");
  };

  return (
    <form action="/search" method="get" role="search" onSubmit={onSubmit} className={cn("max-w-[35rem]", className)}>
      <label htmlFor={id} className="sr-only">
        Search experiences
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          name="q"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder={placeholder}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-12 min-w-0 flex-1 rounded-[var(--radius-control)] border border-ink-300 bg-paper px-3.5 text-base text-ink-900 outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-500 focus-visible:border-ink-900 focus-visible:shadow-[0_0_0_3px_var(--color-ink-800)]"
        />
        <Button type="submit" aria-label="Search" className="h-12 w-12 shrink-0 px-0">
          <Search className="h-5 w-5" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}
