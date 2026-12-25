"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { PresetLinks, TEXT_LINK, useMoreFilters } from "@/app/admin/_components/bookings/filter-controls";
import { FormCheckbox } from "@/app/admin/_components/select-box";
import { FormField, INPUT_CLASS, Panel } from "@/app/admin/_components/ui";
import { Button } from "@/components/ui/button";
import { BOOKING_SOURCES, type BookingStateFilter } from "@/server/staffdesk/after-sale-contracts";
import { BOOKINGS_PATH, SEARCH_MIN, STATE_WORDS, bookingsHref, type BookingQuery, type BookingSpan } from "@/server/staffdesk/booking-list-query";

/**
 * The search and filters of "All bookings": a plain GET form, so the address holds everything and works without
 * JavaScript. `sellers` is null for someone who sees only their own bookings; source and seller are then not offered.
 */
export function BookingFilterForm({ q, span, tooShort, sellers, csv }: { q: BookingQuery; span: BookingSpan; tooShort: boolean; sellers: { id: string; name: string }[] | null; csv: ReactNode }) {
  const set = [q.from, q.to, q.state !== "all", sellers && q.source !== "all", sellers && q.by !== "all", q.noPickup].filter(Boolean).length;
  // From an old link: the list is filtered, so the field must not say "All".
  const unknownSeller = q.by !== "all" && !sellers?.some((s) => s.id === q.by);
  const more = useMoreFilters(set, "f-more-from f-more-to f-more-fields f-more-pickup f-more-rest");
  const preset = (day: NonNullable<BookingQuery["day"]>, label: string) => ({ href: bookingsHref({ ...q, day, from: "", to: "", page: 1 }), label, on: span.preset === day });
  // `key`: a field follows the address when a link changes it.
  const select = (name: string, label: string, value: string, options: [string, string][]) => (
    <FormField label={label} htmlFor={`f-${name}`}>
      <select key={value} id={`f-${name}`} name={name} defaultValue={value} className={INPUT_CLASS}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </FormField>
  );
  const dateInput = (name: "from" | "to", label: string) => (
    <div id={`f-more-${name}`} className={more.folded}>
      <FormField label={label} htmlFor={`f-${name}`}>
        <input
          key={q[name]}
          id={`f-${name}`}
          name={name}
          type="date"
          defaultValue={q[name]}
          aria-invalid={span.problem ? true : undefined}
          aria-describedby={span.problem ? "f-dates-error" : undefined}
          className={INPUT_CLASS}
        />
      </FormField>
    </div>
  );
  return (
    <Panel className="mb-4 print:hidden">
      <form action={BOOKINGS_PATH} method="get" role="search" aria-label="Find a booking" className="space-y-4">
        {q.day ? <input type="hidden" name="day" value={q.day} /> : null}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_auto_10rem_10rem]">
          <FormField label="Search" htmlFor="f-q" error={tooShort ? `Type at least ${SEARCH_MIN} characters.` : undefined}>
            <input
              key={q.q}
              id="f-q"
              name="q"
              type="search"
              defaultValue={q.q}
              placeholder="Name, phone, email or reference"
              autoComplete="off"
              aria-invalid={tooShort || undefined}
              aria-describedby={tooShort ? "f-q-error" : undefined}
              className={`${INPUT_CLASS} placeholder:text-ink-500`}
            />
          </FormField>
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-ink-800" aria-hidden="true">
              Travel date
            </p>
            <PresetLinks label="Travel date" items={[preset("today", "Today"), preset("tomorrow", "Tomorrow"), preset("any", "Any date")]} />
          </div>
          {more.button}
          {dateInput("from", "From")}
          {dateInput("to", "To")}
        </div>
        {span.problem ? (
          <p id="f-dates-error" role="alert" className="text-sm font-semibold text-[var(--color-danger)]">
            {span.problem}
          </p>
        ) : null}
        <div id="f-more-fields" className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 ${more.folded}`}>
          {select("state", "State", q.state, (Object.keys(STATE_WORDS) as BookingStateFilter[]).map((k) => [k, STATE_WORDS[k]]))}
          {sellers ? select("source", "Source", q.source, [["all", "All"], ...Object.entries(BOOKING_SOURCES)]) : null}
          {sellers ? select("by", "Sold by", q.by, [["all", "All"], ...sellers.map((s): [string, string] => [s.id, s.name]), ...(unknownSeller ? [[q.by, "Unknown"] as [string, string]] : [])]) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span id="f-more-pickup" className={`${more.folded} flex min-h-11 items-center max-sm:w-full [&_label]:flex [&_label]:min-h-11 [&_label]:items-center [&_label]:text-sm [&>span]:items-center`}>
            <FormCheckbox key={String(q.noPickup)} id="f-nopickup" name="nopickup" defaultChecked={q.noPickup}>
              Only without pickup time
            </FormCheckbox>
          </span>
          <Button type="submit" className="max-sm:w-full">
            Search
          </Button>
          <div id="f-more-rest" className={`flex flex-1 flex-wrap items-center gap-x-4 gap-y-3 max-sm:basis-full ${more.folded}`}>
            <Link href={BOOKINGS_PATH} className={`${TEXT_LINK} max-sm:w-full max-sm:justify-center`}>
              Clear
            </Link>
            {csv ? <div className="max-sm:w-full sm:ml-auto">{csv}</div> : null}
          </div>
        </div>
      </form>
    </Panel>
  );
}
