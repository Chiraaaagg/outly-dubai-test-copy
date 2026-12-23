"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import type { ActionResult } from "@/app/admin/_actions/result";
import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList, AutocompletePopup, AutocompleteStatus } from "@/components/desk-imports/autocomplete";
import { reach, refusalText } from "../home/reach";

const WAIT_MS = 250;
const MIN_LETTERS = 2;

interface Answer<T> {
  query: string;
  items: T[];
  error: string | null;
}

/** One search field over a server list: activities and pickup hotels. The server filters; late answers are dropped. */
export function AsyncSearch<T>({
  label,
  placeholder,
  initial = "",
  load,
  onFound,
  textOf,
  keyOf,
  blocked,
  found,
  children,
  onPick,
}: {
  label: string;
  placeholder: string;
  initial?: string;
  load: (query: string) => Promise<ActionResult<T[]>>;
  /** Every answer, also the first one for `initial`. */
  onFound?: (items: T[]) => void;
  textOf: (item: T) => string;
  keyOf: (item: T) => string;
  blocked?: (item: T) => boolean;
  /** "4 can be booked now" */
  found: (items: T[]) => string;
  children: (item: T) => ReactNode;
  onPick: (item: T) => void;
}) {
  const [text, setText] = useState(initial);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const query = text.trim();
  const enough = query.length >= MIN_LETTERS;

  // The newest callbacks without asking again on every render.
  const latest = useRef({ load, onFound });
  useEffect(() => {
    latest.current = { load, onFound };
  });
  useEffect(() => {
    if (!enough) return;
    let over = false;
    const timer = window.setTimeout(async () => {
      const result = await reach(() => latest.current.load(query));
      if (over) return;
      setAnswer({ query, items: result.ok ? result.data : [], error: result.ok ? null : refusalText(result) });
      if (result.ok) latest.current.onFound?.(result.data);
    }, WAIT_MS);
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [query, enough]);

  // Only rows of the present query. The list marks a row by its place, so an old mark would land on another activity.
  const items = enough && answer?.query === query ? answer.items : [];
  let status: string;
  if (!enough) status = `Type ${MIN_LETTERS} letters or more.`;
  else if (answer?.query !== query) status = "Searching";
  else if (answer.error) status = answer.error;
  else status = items.length ? found(items) : `Nothing matches "${query}". Try a shorter word.`;

  return (
    <Autocomplete filter={null} autoHighlight keepHighlight openOnInputClick open={open} onOpenChange={setOpen} items={items} itemToStringValue={(item: unknown) => textOf(item as T)} value={text} onValueChange={(v) => setText(v)}>
      <AutocompleteInput
        aria-label={label}
        placeholder={placeholder}
        startAddon={<Search />}
        onKeyDown={(e) => {
          // Escape closes the list. It never empties the field.
          if (e.key === "Escape" && !open) e.preventBaseUIHandler();
          // Enter takes the marked result, the first one by default. While a search is running it does nothing.
          if (e.key === "Enter" && open && enough && answer?.query !== query) {
            e.preventDefault();
            e.preventBaseUIHandler();
          }
        }}
      />
      <AutocompletePopup>
        <AutocompleteStatus>{status}</AutocompleteStatus>
        <AutocompleteList>
          {(item: T) => (
            <AutocompleteItem key={keyOf(item)} value={item} disabled={blocked?.(item) ?? false} onClick={() => onPick(item)} className="justify-between gap-4 data-disabled:text-ink-600">
              {children(item)}
            </AutocompleteItem>
          )}
        </AutocompleteList>
      </AutocompletePopup>
    </Autocomplete>
  );
}
