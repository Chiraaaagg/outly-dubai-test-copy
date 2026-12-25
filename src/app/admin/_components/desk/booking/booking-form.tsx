"use client";

import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { getOffer, pickupHotels } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { Skeleton } from "@/components/ui/primitives";
import type { DeskFileView, DeskLineDraft, DeskOfferDetail } from "@/server/staffdesk/contracts";
import { reach, refusalText } from "../home/reach";
import { ActivityStep } from "./activity-step";
import { AsyncSearch } from "./async-search";
import { ClientForm, type ClientInput } from "./client-form";
import { lineFor, lineOf, optionKey } from "./text";
import type { DraftEditor } from "./use-desk-file";
import { ClientHistory } from "./client-history";
import { useKeepFocus } from "./use-keep-focus";
import { WhenStep } from "./when-step";

type Step = "client" | "activity" | "when" | "hotel";
type Detail = { key: string; offer: DeskOfferDetail | null; error: string | null };

/** The left side: short steps, one after the other. A finished step folds into one line with Change. */
export const BookingForm = memo(function BookingForm({
  view,
  editor,
  today,
  onSaveClient,
}: {
  view: DeskFileView;
  editor: Pick<DraftEditor, "draft" | "edited" | "saving" | "error" | "edit" | "flush">;
  /** Dubai date, "YYYY-MM-DD". */
  today: string;
  onSaveClient: (c: ClientInput) => Promise<ActionResult<void> | null>;
}) {
  const [open, setOpen] = useState<Step | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const panel = useRef<HTMLElement>(null);
  useKeepFocus(panel);

  const { edited, edit } = editor;
  const locked = !view.can.edit;
  const line = lineOf(editor.draft);
  const saved = view.lines[0] ?? null;
  const checkId = edited ? null : (view.check?.quoteId ?? null);
  const key = line ? optionKey(line) : null;
  const offer = detail?.key === key ? (detail?.offer ?? null) : null;

  // After a price check everything folds, so the agent reads one summary.
  useEffect(() => {
    if (checkId) setOpen(null);
  }, [checkId]);

  // The dates and guest kinds of a saved booking, once the step that needs them is on screen.
  const productId = line?.productId ?? null;
  const variantId = line?.variantId ?? null;
  const whenOpen = !locked && line !== null && (open === "when" || !checkId);
  const wanted = whenOpen && detail?.key !== key;
  useEffect(() => {
    if (!wanted || !productId || !variantId) return;
    let over = false;
    void (async () => {
      const result = await reach(() => getOffer({ productId, variantId }));
      if (!over) setDetail({ key: optionKey({ productId, variantId }), offer: result.ok ? result.data : null, error: result.ok ? null : refusalText(result) });
    })();
    return () => {
      over = true;
    };
  }, [wanted, productId, variantId]);

  const setLine = (next: DeskLineDraft) => edit({ lines: [next] });
  const change = (step: Step) => (locked ? undefined : () => setOpen(step));
  const show = (step: Step, folded: boolean) => !locked && (open === step || !folded);

  // The server words the saved booking. A new activity is named here until it is saved; the later steps stay open until the check.
  const title = edited && offer ? offer.title : (saved?.title ?? "");
  const option = edited && offer ? offer.option : (saved?.option ?? "");
  const pickup = offer ? offer.pickupRequired : (saved?.pickupRequired ?? false);

  return (
    <section ref={panel} tabIndex={-1} aria-label="Booking" className="divide-y divide-ink-200 rounded-[var(--radius-card)] border border-ink-200 bg-paper outline-none">
      <Row
        title="Client"
        summary={
          <>
            {view.client.name}
            <span className="text-ink-600">, {view.client.phoneMasked}</span>
            {view.client.email ? <span className="break-all text-ink-600">, {view.client.email}</span> : null}
            <ClientHistory history={view.history} />
          </>
        }
        open={show("client", true)}
        onChange={change("client")}
      >
        <ClientForm client={view.client} onSave={onSaveClient} onDone={() => setOpen(null)} />
      </Row>

      <Row title="Activity" summary={title ? <>{title}{option ? <span className="text-ink-600">, {option}</span> : null}</> : "Not chosen"} open={show("activity", line !== null)} onChange={change("activity")}>
        <ActivityStep
          title={title}
          productId={productId}
          variantId={variantId}
          onChoose={(chosen) => {
            setDetail({ key: optionKey(chosen), offer: chosen, error: null });
            // The same option again keeps the booking as it is.
            if (optionKey(chosen) !== key) setLine(lineFor(chosen, line));
            setOpen(null);
          }}
        />
      </Row>

      {line ? (
        <Row title="Date and guests" summary={saved?.when ? <>{saved.when}{saved.guests ? <span className="text-ink-600">, {saved.guests}</span> : null}</> : "Not chosen"} open={show("when", checkId !== null)} onChange={change("when")}>
          {offer ? (
            <WhenStep key={key} line={line} offer={offer} today={today} onEdit={setLine} />
          ) : detail?.key === key && detail?.error ? (
            <div role="alert" className="text-sm">
              <p className="font-semibold">{detail.error}</p>
              <TextButton className="mt-1 min-h-11" onClick={() => setDetail(null)}>Try again</TextButton>
            </div>
          ) : (
            <Skeleton className="h-72 rounded-[var(--radius-control)]" />
          )}
        </Row>
      ) : null}

      {line && pickup ? (
        <Row title="Pickup hotel" summary={line.pickup?.hotelName ?? "Not chosen"} open={show("hotel", line.pickup !== null)} onChange={change("hotel")}>
          <AsyncSearch
            key={key}
            label="Search pickup hotels"
            placeholder="Search hotels"
            initial={line.pickup?.hotelName ?? ""}
            load={(query) => pickupHotels({ productId: line.productId, variantId: line.variantId }, query)}
            textOf={(h) => h.name}
            keyOf={(h) => h.hotelRef}
            found={(all) => `${all.length} ${all.length === 1 ? "hotel" : "hotels"}`}
            onPick={(h) => {
              setLine({ ...line, pickup: { hotelRef: h.hotelRef, hotelName: h.name } });
              setOpen(null);
            }}
          >
            {(h) => <span className="min-w-0 font-semibold">{h.name}</span>}
          </AsyncSearch>
          {!line.pickup && view.websiteHotel ? <p className="mt-2 text-sm break-words text-ink-600">Client wrote: {view.websiteHotel}</p> : null}
        </Row>
      ) : null}

      {editor.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-x-4 px-5 py-3 text-sm">
          <p><b>Not saved.</b> {editor.error}</p>
          <TextButton className="min-h-11" onClick={() => void editor.flush()}>Save again</TextButton>
        </div>
      ) : null}
    </section>
  );
});

function TextButton({ className, onClick, children }: { className?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`text-sm font-semibold underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900 ${className ?? ""}`}>
      {children}
    </button>
  );
}

function Row({ title, summary, open, onChange, children }: { title: string; summary: ReactNode; open: boolean; onChange?: () => void; children: ReactNode }) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  // Change moves focus into the step it opened.
  useEffect(() => {
    if (!open || !asked.current) return;
    asked.current = false;
    body.current?.querySelector<HTMLElement>("input, button:not([disabled]):not([tabindex='-1'])")?.focus();
  }, [open]);
  return (
    <div role="group" aria-labelledby={id} className="px-5 py-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-0.5 sm:flex-nowrap">
        <h2 id={id} className="flex-1 pt-0.5 font-sans text-sm font-semibold text-ink-600 sm:w-28 sm:flex-none">
          {title}
        </h2>
        {!open ? <p className="order-3 w-full min-w-0 font-semibold break-words text-ink-900 tnum sm:order-none sm:w-auto sm:flex-1">{summary}</p> : null}
        {!open && onChange ? (
          <button
            type="button"
            onClick={() => {
              asked.current = true;
              onChange();
            }}
            className="relative shrink-0 rounded text-sm font-semibold text-ink-900 underline decoration-ink-400 underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:decoration-ink-900"
          >
            Change<span className="sr-only"> {title.toLowerCase()}</span>
          </button>
        ) : null}
      </div>
      {open ? (
        <div ref={body} className="mt-3">
          {children}
        </div>
      ) : null}
    </div>
  );
}
