"use client";

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { searchLeads } from "@/app/admin/_actions/desk";
import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList, AutocompletePopup, AutocompleteStatus } from "@/components/desk-imports/autocomplete";
import type { DeskLead } from "@/server/staffdesk/contracts";
import { useOpenLead } from "./open-lead";
import { reach, refusalText } from "./reach";

const DEBOUNCE_MS = 250;

/** What the popup says above the results. Announced politely by the list itself. */
export function searchStatus(query: string, busy: boolean, found: number, error: string | null): string {
  if (busy) return "Searching";
  if (error) return error;
  return found ? `${found} found` : `No lead matches "${query}". Start a new booking instead.`;
}

/** "Find existing lead": by name, phone, email or reference. Picking one opens it on the Desk. */
export function LeadSearch() {
  const { open, opening, error: openError } = useOpenLead();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ query: string; leads: DeskLead[]; error: string | null }>({ query: "", leads: [], error: null });
  const query = text.trim();
  const busy = result.query !== query;

  useEffect(() => {
    if (!query) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const r = await reach(() => searchLeads(query));
      if (current) setResult({ query, leads: r.ok ? r.data : [], error: r.ok ? null : refusalText(r) });
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const leads = busy ? [] : result.leads;
  return (
    <div className="w-full sm:w-80" aria-busy={opening || undefined}>
      <Autocomplete
        filter={null}
        items={leads}
        itemToStringValue={(item: unknown) => (item as DeskLead).name}
        value={text}
        onValueChange={(value, details) => {
          if (details.reason !== "item-press") setText(value);
        }}
      >
        <AutocompleteInput aria-label="Find existing lead" placeholder="Find existing lead" startAddon={<Search />} disabled={opening} />
        {query ? (
          <AutocompletePopup aria-busy={busy || undefined}>
            <AutocompleteStatus>{searchStatus(query, busy, leads.length, result.error)}</AutocompleteStatus>
            <AutocompleteList>
              {(lead: DeskLead) => (
                <AutocompleteItem key={lead.id} value={lead} onClick={() => void open(lead.id)}>
                  <span className="min-w-0">
                    <span className="block font-semibold">{lead.name}</span>
                    <span className="block text-sm break-words text-ink-600">{[lead.phoneMasked, lead.note].filter(Boolean).join(", ")}</span>
                  </span>
                </AutocompleteItem>
              )}
            </AutocompleteList>
          </AutocompletePopup>
        ) : null}
      </Autocomplete>
      <p role="status" className="text-sm text-ink-700 not-empty:mt-1.5">
        {opening ? "Opening the lead" : ""}
      </p>
      <p role="alert" className="text-sm font-semibold text-danger not-empty:mt-1.5">
        {openError}
      </p>
    </div>
  );
}
