"use client";

import Link from "next/link";
import { PresetLinks, TEXT_LINK, useMoreFilters } from "@/app/admin/_components/bookings/filter-controls";
import { FormField, INPUT_CLASS, Panel } from "@/app/admin/_components/ui";
import { Button } from "@/components/ui/button";
import { salesHref, salesPresets, type SalesQuery } from "./sales-query";

/** The filter row above all three tabs. One GET form: the address holds the filters, so nothing here has a state of its own. */
export function SalesFilters({ q, problem, sellers, today }: { q: SalesQuery; problem: string | null; sellers: { id: string; name: string }[]; today: string }) {
  const presets = salesPresets(today);
  const agents = q.tab === "agents";
  // Dates that a preset stands for are shown by the preset, so they do not count.
  // On a Monday "Today" is "This week" as well: one of them is marked.
  const current = presets.find((p) => q.from === p.from && q.to === p.to);
  const set = [!current && q.from, !current && q.to, q.by !== "all"].filter(Boolean).length;
  const more = useMoreFilters(set, `s-more-from s-more-to${agents ? "" : " s-more-by"} s-more-clear`);
  const date = (name: "from" | "to", label: string) => (
    <div id={`s-more-${name}`} className={more.folded}>
      <FormField label={label} htmlFor={`s-${name}`} className="sm:w-40">
        <input key={q[name]} id={`s-${name}`} name={name} type="date" defaultValue={q[name]} aria-invalid={problem ? true : undefined} aria-describedby={problem ? "s-dates-error" : undefined} className={INPUT_CLASS} />
      </FormField>
    </div>
  );
  return (
    <Panel className="mb-4">
      <form action="/admin/desk/sales" method="get" aria-label="Filter the sales" className="flex flex-wrap items-end gap-4 max-sm:flex-col max-sm:items-stretch">
        {q.tab === "open" ? null : <input type="hidden" name="show" value={q.tab} />}
        <div className="space-y-1.5">
          <p className="text-sm font-semibold text-ink-800" aria-hidden="true">
            Paid
          </p>
          <PresetLinks label="Paid" items={presets.map((p) => ({ label: p.label, href: salesHref({ ...q, from: p.from, to: p.to, page: 1 }), on: p === current }))} />
        </div>
        {more.button}
        {date("from", "From")}
        {date("to", "To")}
        {agents ? null : (
          <div id="s-more-by" className={more.folded}>
            <FormField label="Sold by" htmlFor="s-by" className="sm:w-44">
              <select key={q.by} id="s-by" name="by" defaultValue={q.by} className={INPUT_CLASS}>
                <option value="all">All</option>
                {sellers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {/* From an old link: the list is filtered, so the field must not say "All". */}
                {q.by === "all" || sellers.some((p) => p.id === q.by) ? null : <option value={q.by}>Unknown</option>}
              </select>
            </FormField>
          </div>
        )}
        <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          <Button type="submit">Search</Button>
          <Link id="s-more-clear" href={salesHref({ tab: q.tab })} className={`${TEXT_LINK} max-sm:justify-center ${more.folded}`}>
            Clear
          </Link>
        </div>
      </form>
      {problem ? (
        <p id="s-dates-error" role="alert" className="mt-3 text-sm font-semibold text-[var(--color-danger)]">
          {problem}
        </p>
      ) : null}
    </Panel>
  );
}
