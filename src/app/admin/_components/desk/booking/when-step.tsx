"use client";

import { useEffect, useId, useRef, useState } from "react";
import { startTimes } from "@/app/admin/_actions/desk";
import { TimeSlotPicker } from "@/components/commerce/time-slot-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Field } from "@/components/ui/field";
import { NumberStepper } from "@/components/ui/number-stepper";
import type { DeskLineDraft, DeskOfferDetail, DeskUnit } from "@/server/staffdesk/contracts";
import { reach, refusalText } from "../home/reach";
import { agesFrom, namedSlots, withAges } from "./text";

type Slot = { slotRef: string; label: string; seatsLeft: number | null };
type Times = { key: string; slots: Slot[]; error: string | null };

/** Date, start time and guests of the chosen option. */
export function WhenStep({ line, offer, today, onEdit }: { line: DeskLineDraft; offer: DeskOfferDetail; today: string; onEdit: (line: DeskLineDraft) => void }) {
  return (
    <div className="grid gap-x-8 gap-y-5 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <Calendar value={line.serviceDate} onSelect={(serviceDate) => onEdit({ ...line, serviceDate, slotRef: null })} min={offer.firstDate} max={offer.lastDate} today={today} />
      <div className="space-y-5">
        {offer.openDated ? (
          <p className="text-sm text-ink-700">No start time to choose for this ticket.</p>
        ) : line.serviceDate ? (
          <StartTimes line={line} date={line.serviceDate} onEdit={onEdit} />
        ) : (
          <p className="text-sm text-ink-700">Choose the date to see the start times.</p>
        )}
        <div className="max-w-sm space-y-3">
          {offer.units.map((u) => (
            <Guests key={u.unitId} unit={u} line={line} onEdit={onEdit} />
          ))}
        </div>
      </div>
    </div>
  );
}

function StartTimes({ line, date, onEdit }: { line: DeskLineDraft; date: string; onEdit: (line: DeskLineDraft) => void }) {
  const heading = useId();
  const [times, setTimes] = useState<Times | null>(null);
  const [again, setAgain] = useState(0);
  const { productId, variantId } = line;
  const key = `${productId}|${variantId}|${date}|${again}`;

  const latest = useRef({ line, onEdit });
  useEffect(() => {
    latest.current = { line, onEdit };
  });
  useEffect(() => {
    let over = false;
    void (async () => {
      const result = await reach(() => startTimes({ productId, variantId, serviceDate: date }));
      if (over) return;
      setTimes({ key, slots: result.ok ? result.data : [], error: result.ok ? null : refusalText(result) });
      // One time only: nothing to choose, so it is taken and said.
      const { line: now, onEdit: edit } = latest.current;
      const only = result.ok && result.data.length === 1 ? result.data[0] : null;
      if (only && only.seatsLeft !== 0 && now.slotRef !== only.slotRef) edit({ ...now, slotRef: only.slotRef });
    })();
    return () => {
      over = true;
    };
  }, [key, productId, variantId, date]);

  const ready = times?.key === key ? times : null;
  if (ready?.error)
    return (
      <div role="alert" className="text-sm">
        <p className="font-semibold">{ready.error}</p>
        <Button type="button" variant="outline" size="sm" className="mt-2 min-h-11" onClick={() => setAgain((n) => n + 1)}>
          Look again
        </Button>
      </div>
    );
  // Also the answer for an activity sold by date alone, so the date may still be good: the price check knows.
  if (ready && ready.slots.length === 0) return <p className="text-sm text-ink-700">No start time to choose on this date. Check the price, or choose another date.</p>;
  const only = ready && ready.slots.length === 1 ? ready.slots[0] : undefined;
  if (only && only.seatsLeft !== 0)
    return (
      <p className="text-sm text-ink-700">
        Starts at <b className="tnum">{only.label}</b>, the only time.
      </p>
    );

  const slots = namedSlots(ready?.slots ?? []);
  return (
    <div>
      <h3 id={heading} className="mb-2 font-sans text-sm font-bold">
        Start time
      </h3>
      <TimeSlotPicker
        labelledBy={heading}
        date={date}
        loading={!ready}
        value={slots.find((s) => s.slotRef === line.slotRef)?.name}
        onValueChange={(name) => {
          const slot = slots.find((s) => s.name === name);
          if (slot) onEdit({ ...line, slotRef: slot.slotRef });
        }}
        slots={slots.map((s) => ({ time: s.name, status: s.seatsLeft === 0 ? "sold_out" : "available" }))}
      />
    </div>
  );
}

function Guests({ unit, line, onEdit }: { unit: DeskUnit; line: DeskLineDraft; onEdit: (line: DeskLineDraft) => void }) {
  const count = line.units[unit.unitId] ?? 0;
  // Typed ages stay here; the booking gets them once each guest has one.
  const [typed, setTyped] = useState<string[]>(() => (line.ages?.[unit.unitId] ?? []).map(String));
  const update = (n: number, ages: string[]) => {
    setTyped(ages);
    const next = { ...line, units: { ...line.units, [unit.unitId]: n } };
    onEdit(unit.agesNeeded ? withAges(next, unit.unitId, agesFrom(ages, n)) : next);
  };
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm font-bold">{unit.label}</p>
        <NumberStepper label={unit.label.toLowerCase()} value={count} min={unit.min} max={unit.max} onChange={(n) => update(n, typed.slice(0, n))} />
      </div>
      {unit.agesNeeded && count > 0 ? (
        <div className="mt-2 grid grid-cols-2 gap-2 min-[375px]:grid-cols-3">
          {Array.from({ length: count }, (_, i) => (
            <Field
              key={i}
              label={`Age, ${unit.label.toLowerCase()} ${i + 1}`}
              required
              inputMode="numeric"
              maxLength={3}
              autoComplete="off"
              value={typed[i] ?? ""}
              onValueChange={(v) => update(count, Array.from({ length: count }, (_, j) => (j === i ? v : (typed[j] ?? ""))))}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
