import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The staff cancel of a Desk item shows only what the service offered (`item.staffCancellation`); so does an open cancellation made by hand (doc 32). */

vi.mock("@/app/admin/_actions/bookings", () => ({
  approveResolutionAction: vi.fn(),
  cancelDeskBookingAction: vi.fn(),
  checkManualCancelAction: vi.fn(),
  deliberateReadAction: vi.fn(),
  recordReturnedAction: vi.fn(),
  refuseManualCancelAction: vi.fn(),
  requestRefetchAction: vi.fn(),
  requestResolutionAction: vi.fn(),
}));

/** The last answer of the form's action, as `useActionState` keeps it. Null: nothing was pressed. */
const last = vi.hoisted(() => ({ result: null as unknown, inTurn: null as unknown[] | null }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useActionState: (action: never, first: never) => (last.inTurn ? [last.inTurn.shift() ?? null, () => {}, false] : last.result ? [last.result, () => {}, false] : react.useActionState(action, first)) };
});

const { CloseManualRequestForm, CloseRefundFailedForm, ManualCancelPanel, StaffCancelForm } = await import("../booking-actions");
type Offer = Parameters<typeof StaffCancelForm>[0]["offer"];
const render = (offer: Offer) => renderToStaticMarkup(h(StaffCancelForm, { orderId: "order-1", orderItemId: "item-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", offer, request: null }));

describe("StaffCancelForm", () => {
  it("draws nothing without an offer", () => {
    expect(render(null)).toBe("");
  });

  it("offers the cancel with its refund and deadline, and sends nothing before the dialog", () => {
    const html = render({ allowed: true, percent: 100, byHand: false, refundMinor: "123450", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: false });
    expect(html).toContain("Cancel booking");
    expect(html).toContain("Free cancellation until Fri 25 Dec, 15:00. Refund AED 1,234.50.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Send to a manager");
    expect(html).not.toContain("by hand");
  });

  it("in a refund step it says how much, until when, and what to do first", () => {
    const html = render({ allowed: true, percent: 75, byHand: true, refundMinor: "17175", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: false });
    expect(html).toContain("Up to 75% back if asked before Fri 25 Dec, 15:00. At most AED 171.75.");
    expect(html).toContain("ask TravelDesk operations to cancel it by hand");
    expect(html).not.toContain("Free cancellation");
  });

  it("a step the client asked in earlier shows no deadline, only why it still counts", () => {
    const html = render({ allowed: true, percent: 75, byHand: true, refundMinor: "17175", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: true });
    expect(html).toContain("Up to 75% back, fixed when the client asked our team. At most AED 171.75.");
    expect(html).not.toContain("until");
  });

  it("a client who asked while it was free: up to 100%, made by hand, and never promised", () => {
    const html = render({ allowed: true, percent: 100, byHand: true, refundMinor: "22900", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: true });
    expect(html).toContain("Up to 100% back, fixed when the client asked our team. At most AED 229.");
    expect(html).toContain("ask TravelDesk operations to cancel it by hand");
    expect(html).not.toMatch(/Free cancellation|until|[Ff]ull refund/);
  });

  it("outside the policy it asks a manager, and says that this cancels nothing", () => {
    const html = render({ allowed: false, message: "Outside free cancellation. Send to a manager.", canAskManager: true });
    expect(html).toMatch(/<input type="hidden" name="kind" value="exception"\/>/);
    for (const [name, value] of [["orderId", "order-1"], ["orderItemId", "item-1"], ["reference", "OUT-000001"]]) expect(html).toContain(`name="${name}" value="${value}"`);
    expect(html).toContain("Nothing is cancelled or refunded by this.");
    expect(html).not.toContain("Cancel booking");
  });

  it("only says why when a manager cannot help either", () => {
    const html = render({ allowed: false, message: "Tickets cannot be cancelled.", canAskManager: false });
    expect(html).toContain("Tickets cannot be cancelled.");
    expect(html).not.toMatch(/<form|<button/);
  });
});

describe("StaffCancelForm after the page refreshed itself", () => {
  type OpenRequest = Parameters<typeof StaffCancelForm>[0]["request"];
  const refused = { allowed: false, message: "TravelDesk refused to cancel it. The booking and its ticket stand.", canAskManager: false } as const;
  const sending = { id: "req-1", status: "requested", manual: false };
  const show = (offer: Offer, request: OpenRequest) => renderToStaticMarkup(h(StaffCancelForm, { orderId: "order-1", orderItemId: "item-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", offer, request }));
  const line = (html: string) => /<p tabindex="-1" role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
  const pressed = (offer: Offer, request: OpenRequest) => {
    last.result = { ok: true, data: { message: "Cancelling with TravelDesk", request: sending } };
    try {
      return show(offer, request);
    } finally {
      last.result = null;
    }
  };

  it("the status line stays when the ending buttons arrive, and says so", () => {
    expect(line(pressed(null, sending))).toBe("Cancelling with TravelDesk");
    expect(line(pressed(null, { ...sending, manual: true }))).toBe("This cancellation now needs our team. The next step is below.");
  });

  it("once a share is recorded the older line goes: the panel below has the newer answer", () => {
    const byHand = { ...sending, manual: true };
    const saved = (request: OpenRequest) => {
      last.result = { ok: true, data: { message: "Saved. Now ask TravelDesk operations", request: byHand } };
      try {
        return show(null, request);
      } finally {
        last.result = null;
      }
    };
    expect(line(saved({ ...byHand, recorded: false }))).toBe("Saved. Now ask TravelDesk operations");
    expect(line(saved({ ...byHand, recorded: true }))).toBe("");
    expect(line(pressed(null, { ...byHand, recorded: true }))).toBe("");
  });

  it("after an ordinary refusal the status line says it, once", () => {
    const html = pressed(refused, null);
    expect(line(html)).toBe(refused.message);
    expect(html.split(refused.message)).toHaveLength(2);
    // Opened later: plain text, and nothing to announce.
    expect(show(refused, null)).toContain(refused.message);
    expect(line(show(refused, null))).toBe("");
  });

  it("someone who only watches a cancel on its way has the line ready; an open hand cancellation adds nothing", () => {
    expect(line(show(null, sending))).toBe("");
    expect(show(null, { ...sending, manual: true })).toBe("");
  });
});

describe("ManualCancelPanel", () => {
  type Request = Parameters<typeof ManualCancelPanel>[0]["request"];
  const open = { requestId: "req-1", percent: 75, maxMinor: "17175", payableMinor: "22900", returnedPercent: null, returnedMinor: null, currency: "AED", stepUntilUtc: "2026-12-25T11:00:00.000Z", supplierRef: "900123", supplierCancelled: false, late: false, refundRefused: false };
  const stateOf = (request: Request) => request && { status: request.refundRefused ? "refund_failed" : "requested", returned: request.returnedPercent };
  const panel = (request: Request, mayAct = true) => renderToStaticMarkup(h(ManualCancelPanel, { orderId: "order-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", request, latestId: request?.requestId ?? null, state: stateOf(request), mayAct, evidenceMax: 120 }));

  it("draws nothing without an open request", () => {
    expect(panel(null)).toBe("");
  });

  it("says the most the client can get, what to do first, and offers every answer", () => {
    const html = panel(open);
    expect(html).toContain("Cancellation asked. The client gets what TravelDesk returns, at most 75%, AED 171.75.");
    expect(html).toContain("First ask TravelDesk operations what share they return, and to cancel booking 900123 by hand, before Fri 25 Dec, 15:00. If it is less than 75%, ask the client before TravelDesk cancels.");
    expect(html).toContain("No refund starts before both.");
    expect(html).toContain("Check with TravelDesk");
    expect(html).toContain("TravelDesk refused");
    expect(html).toContain('name="requestId" value="req-1"');
    expect(html).not.toMatch(/promised|[\u2013\u2014]/);
  });

  it("the percent field: labelled, empty until something is recorded, and never above the most", () => {
    const field = (html: string) => /<input[^>]*name="percent"[^>]*>/.exec(html)![0];
    const html = panel(open);
    expect(html).toMatch(/<label for="returned-req-1-percent"[^>]*>TravelDesk returns \(%\)/);
    for (const part of ['id="returned-req-1-percent"', 'min="0"', 'max="75"', 'step="1"', "required"]) expect(field(html)).toContain(part);
    expect(field(html)).not.toContain("value=");
    // Before the check and after it: the refund waits for the record either way.
    expect(field(panel({ ...open, supplierCancelled: true }))).toContain('max="75"');
    expect(field(panel({ ...open, returnedPercent: 0, returnedMinor: "0" }))).toContain('value="0"');
    // What the page put there is named, so an untouched field does not stop the refresh.
    expect(field(html)).toContain('data-prefilled=""');
    expect(field(panel({ ...open, returnedPercent: 40, returnedMinor: "9160" }))).toContain('data-prefilled="40"');
  });

  it("once it is recorded it says what the client gets, and what is left to do", () => {
    const some = { ...open, returnedPercent: 40, returnedMinor: "9160" };
    expect(panel(some)).toContain("Recorded: TravelDesk returns 40%, so the client gets AED 91.60.");
    expect(panel(some)).toContain("When TravelDesk operations say they cancelled booking 900123, press Check with TravelDesk. No refund starts before that.");
    expect(panel({ ...some, supplierCancelled: true })).toContain("so the client gets AED 91.60. The refund starts by itself.");
    const nothing = panel({ ...open, returnedPercent: 0, returnedMinor: "0", supplierCancelled: true });
    expect(nothing).toContain("Recorded: TravelDesk returns nothing, so the client gets no refund. The request closes by itself.");
    expect(nothing).not.toContain("The refund starts");
  });

  it("nothing to press or fill in for someone who may not cancel", () => {
    for (const r of [open, { ...open, supplierCancelled: true }]) expect(panel(r, false)).not.toMatch(/<form|<button|<input/);
    expect(panel(open, false)).toContain("at most 75%");
    // Nor the name of a button they do not have: who does it instead.
    expect(panel(open, false)).not.toContain("press Check with TravelDesk");
    expect(panel(open, false)).toContain("Tell a manager or our operations team. They ask TravelDesk what share it returns, and to cancel booking 900123 by hand, before Fri 25 Dec, 15:00.");
    expect(panel({ ...open, supplierCancelled: true }, false)).toContain("No refund starts until someone records what TravelDesk returns. Tell a manager or our operations team.");
  });

  it("cancelled at TravelDesk with nothing recorded: only the record is left, and no refund starts by itself", () => {
    const done = panel({ ...open, supplierCancelled: true });
    expect(done).toContain("TravelDesk shows it cancelled. No refund starts until someone records what TravelDesk returns.");
    expect(done).toContain('name="percent"');
    expect(done).not.toMatch(/Check with TravelDesk|TravelDesk refused|starts by itself/);
  });

  it("a late cancel: TravelDesk made it already, so nobody is asked to cancel or refuse it", () => {
    const late = { ...open, percent: 100, maxMinor: "22900", stepUntilUtc: null, late: true };
    const html = panel(late);
    expect(html).toContain("TravelDesk has already cancelled booking 900123. Record what TravelDesk returns, then press Check with TravelDesk.");
    expect(html).toMatch(/<button.*Check with TravelDesk<\/span><\/button>/);
    expect(html).not.toMatch(/First ask|TravelDesk refused|[\u2013\u2014]/);
    expect(panel({ ...late, returnedPercent: 100, returnedMinor: "22900" })).toContain("so the client gets AED 229.00. TravelDesk has already cancelled booking 900123. Press Check with TravelDesk.");
    expect(panel(late, false)).toContain("TravelDesk has already cancelled booking 900123. Tell a manager or our operations team.");
    expect(panel(late, false)).not.toMatch(/<form|<button/);
  });

  it("an answer is shown only while it is about the item's newest request", () => {
    // "The booking stays" must not stand beside a new cancellation, nor "still booked".
    expect(src).toContain("refused?.ok && refused.data.requestId === latestId ? refused.data : null");
    expect(src).toContain("checked?.ok && checked.data.requestId === latestId ? checked.data : null");
  });

  it("only the newest of the three answers is shown", () => {
    const answered = (checked: unknown, recorded: unknown, refused: unknown, request: Request = open) => {
      last.inTurn = [checked, recorded, refused];
      try {
        return panel(request);
      } finally {
        last.inTurn = null;
      }
    };
    const said = (message: string, turn: number) => ({ ok: true, data: { message, ended: false, requestId: "req-1", speaksOf: { statuses: ["requested"] } }, turn, since: 1 });
    const line = (html: string) => /<p tabindex="-1" role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
    expect(line(answered(said("Checked", 1), said("Noted", 2), null))).toBe("Noted");
    expect(line(answered(said("Checked", 3), said("Noted", 2), null))).toBe("Checked");
    // "Not saved as refused" is old once the share is recorded.
    expect(line(answered(null, said("Noted", 2), said("Not saved", 1)))).toBe("Noted");
    expect(line(answered(null, said("Noted", 2), said("Not saved", 3)))).toBe("Not saved");
    // A failed check goes with the next answer too, and a refused record hides an older one.
    const failed = (turn: number) => ({ ok: false, code: "error", message: "Check failed", turn });
    expect(answered(failed(1), said("Noted", 2), null)).not.toContain("Check failed");
    expect(answered(failed(3), said("Noted", 2), null)).toContain("Check failed");
    expect(line(answered(said("Checked", 1), { ...failed(2), message: "Too high" }, null))).toBe("");
  });

  it("source: a saved answer that is no longer true loses its words only: the line stays, and nothing takes the focus", () => {
    expect(src).toContain("stillTrue(states.slice(newest.since - 1), saved.speaksOf) ? saved.message : null");
    // Taken when the button is pressed, before the answer and the refresh it brings.
    expect(src).toMatch(/const since = shownCount\.current;\s+const result = await reach\(call\);/);
    // What moves the focus, and what keeps the line in place, does not look at it.
    expect(src).toContain("if (!request && !closed && !ended && !noted && !stopped) return null;");
    expect(src.match(/stillTrue\(/g)).toHaveLength(1);
  });

  it("a record refused for good is said in the status line, also when the form or the whole request is gone", () => {
    const refusedRecord = (code: string, request: Request, latestId: string | null) => {
      last.inTurn = [null, { ok: false, code, message: "This request is not open any more. Nothing changed.", turn: 1, about: "req-1" }, null];
      try {
        return renderToStaticMarkup(h(ManualCancelPanel, { orderId: "order-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", request, latestId, state: stateOf(request), mayAct: true, evidenceMax: 120 }));
      } finally {
        last.inTurn = null;
      }
    };
    const line = (html: string) => /<p tabindex="-1" role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
    expect(line(refusedRecord("CONFLICT", null, "req-1"))).toBe("This request is not open any more. Nothing changed.");
    expect(line(refusedRecord("CONFLICT", open, "req-1"))).toBe("This request is not open any more. Nothing changed.");
    // Asked again in the meantime: the sentence is not about the request on the screen.
    expect(line(refusedRecord("CONFLICT", { ...open, requestId: "req-2" }, "req-2"))).toBe("Nothing changed. That request is closed. This is a newer one.");
    // One that can be corrected stays in the dialog, and is not said twice.
    expect(line(refusedRecord("VALIDATION_FAILED", open, "req-1"))).toBe("");
    expect(refusedRecord("VALIDATION_FAILED", null, "req-1")).toBe("");
  });

  it("a check or a noted refusal that comes too late is said in the same line; an unclear answer never is", () => {
    const gone = "This request is not open any more. Nothing changed.";
    const late = (which: "check" | "refuse", request: Request, latestId: string, code = "CONFLICT") => {
      const answer = { ok: false, code, message: gone, turn: 1, about: "req-1" };
      last.inTurn = which === "check" ? [answer, null, null] : [null, null, answer];
      try {
        return renderToStaticMarkup(h(ManualCancelPanel, { orderId: "order-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", request, latestId, state: stateOf(request), mayAct: true, evidenceMax: 120 }));
      } finally {
        last.inTurn = null;
      }
    };
    const line = (html: string) => /<p tabindex="-1" role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
    for (const which of ["check", "refuse"] as const) {
      expect(line(late(which, null, "req-1")), which).toBe(gone);
      expect(line(late(which, { ...open, supplierCancelled: true }, "req-1")), which).toBe(gone);
      expect(line(late(which, { ...open, requestId: "req-2" }, "req-2")), which).toBe("Nothing changed. That request is closed. This is a newer one.");
      // An unclear answer is no end: never in this line, not even later, when the request is gone.
      for (const code of ["UNAVAILABLE", "unreachable"]) {
        expect(late(which, null, "req-1", code), which).toBe("");
        expect(line(late(which, { ...open, supplierCancelled: true }, "req-1", code)), which).toBe("");
      }
    }
    // Said once: the check has no alert beside it, and the refusal is in its dialog while that is there.
    expect(late("check", open, "req-1").split(gone)).toHaveLength(2);
    expect(line(late("refuse", open, "req-1"))).toBe("");
  });

  it("source: the dialog of a noted refusal belongs to one request, and never opens for a newer one", () => {
    expect(src).toContain("<AlertDialog key={request.requestId} open={askedFor === request.requestId}");
    expect(src).toContain("refused && !refused.ok && refused.about === request.requestId && <Problem");
  });

  it("its refund was refused here: the record can be corrected, and nobody reads that a refund starts", () => {
    const failed = { ...open, supplierCancelled: true, refundRefused: true, returnedPercent: 40, returnedMinor: "9160" };
    const html = panel(failed);
    expect(html).toContain("Recorded: TravelDesk returns 40%, so the client gets AED 91.60. The refund was not made here and does not start by itself.");
    expect(html).toMatch(/<input[^>]*name="percent"[^>]*value="40"/);
    expect(html).not.toMatch(/The refund starts by itself|Check with TravelDesk|TravelDesk refused/);
    expect(panel({ ...failed, returnedPercent: null, returnedMinor: null })).toContain("Nobody recorded what TravelDesk returns.");
    expect(panel(failed, false)).not.toMatch(/<form|<button|<input/);
    // A 0 that did not close it: nobody is sent to refund anything.
    const nothing = panel({ ...failed, returnedPercent: 0, returnedMinor: "0" });
    expect(nothing).toContain("Recorded: TravelDesk returns nothing, so the client gets no refund. This request is still open. Record 0 again to close it.");
    expect(nothing).not.toContain("refunds at the payment provider");
    expect(nothing).toMatch(/<input[^>]*name="percent"[^>]*value="0"/);
  });

  it("a lock that cannot be read shows no amount, and nothing can be recorded against it", () => {
    const html = panel({ ...open, percent: null, maxMinor: null });
    expect(html).toContain("The most the client can get cannot be read. Send this to a manager.");
    expect(html).toContain("No refund is made until a manager handles it.");
    expect(html).not.toMatch(/AED|name="percent"/);
  });
});

describe("CloseRefundFailedForm", () => {
  const close = (share: Parameters<typeof CloseRefundFailedForm>[0]["share"]) => renderToStaticMarkup(h(CloseRefundFailedForm, { targetId: "req-1", reference: "OUT-000001", evidenceMax: 120, share }));

  it("says how much is due beside the button, and nothing for one that is not made by hand", () => {
    expect(close({ percent: 40, minor: "18000", currency: "AED", recorded: true })).toContain("Refund exactly 40%, AED 180.00. Money that already went back counts too.");
    expect(close({ percent: 75, minor: "33750", currency: "AED", recorded: false })).toContain("Refund at most 75%, AED 337.50,");
    const whole = close(null);
    expect(whole).not.toMatch(/Refund (exactly|at most)/);
    expect(whole).toContain("does not cover what this client is owed");
    expect(whole).not.toContain("cover the item");
    expect(whole).toMatch(/name="outcome" value="refunded_at_provider"/);
  });

  it("recorded as nothing: the button, its text and what it sends all say that it closes with no refund", () => {
    const html = close({ percent: 0, minor: "0", currency: "AED", recorded: true });
    expect(html).toContain("Close this request with no refund");
    expect(html).toContain("TravelDesk returns nothing. Refund nothing.");
    expect(html).toContain("This ends the request as cancelled with no refund. No money moves.");
    expect(html).toContain(">Close with no refund</span></button>");
    expect(html).toMatch(/name="outcome" value="no_refund_due"/);
    expect(html).not.toMatch(/as refunded|refund it there|already went back counts/);
  });
});

describe("CloseManualRequestForm", () => {
  const close = (open: boolean) => renderToStaticMarkup(h(CloseManualRequestForm, { targetId: "req-1", reference: "OUT-000001", evidenceMax: 120, open }));

  it("shows only while the request waits", () => {
    expect(close(true)).toContain("Close without a refund");
    expect(close(false)).toBe("");
  });
});

const src = readFileSync(join(process.cwd(), "src/app/admin/(console)/bookings/[reference]/booking-actions.tsx"), "utf8");

describe("answers and typed fields", () => {
  it("every form that asks for evidence keeps what was typed when it is refused", () => {
    const forms = src.split(/<form(?=\s)/).slice(1).filter((f) => f.split("</form>")[0].includes("<EvidenceField"));
    expect(forms).toHaveLength(5);
    // The record asks once more in a dialog, so its form only opens that, and the typed values stay for a correction.
    const record = forms.find((f) => f.includes("TravelDesk returns (%)"))!;
    const others = forms.filter((f) => f !== record);
    expect(record).toMatch(/^\s+action=\{ask\}[\s\S]*?onSubmit=\{\(e\) => \{\s+e\.preventDefault\(\);\s+ask\(new FormData\(e\.currentTarget\)\);/);
    for (const f of others) expect(f).toMatch(/^ action=\{action\} onSubmit=\{keepTyped\(action\)\}/);
  });

  it("cancelled at TravelDesk after all is good news, not an error", () => {
    const branch = src.split('r.reason === "supplier_shows_cancelled")')[1].split(");")[0];
    expect(branch).toContain('role="status"');
    expect(branch).toContain("--color-success");
  });
});

describe("the record form and the page's own refresh", () => {
  it("source: a new recorded share is shown only in an untouched field, and saved evidence does not stay typed", () => {
    expect(src).toContain("percentToShow({ value: field.current.value, shown: shown.current, recorded: prefilled, saved })");
    expect(src).toMatch(/shown\.current = prefilled;\s+\}, \[result, prefilled\]\);/);
    expect(src).toContain('if (saved && evidence.current) evidence.current.value = "";');
  });

  it("source: the dialog's amount is worked out only for a whole number from 0 to the most", () => {
    expect(src).toContain("const percent = draft && wholePercent(draft.percent, max);");
    expect(src).toContain("const amount = percent && request.payableMinor ?");
    expect(src).toContain("`Enter a whole number from 0 to ${max}.`");
  });
});

describe("keyboard focus", () => {
  it("source: a refresh that takes the focused button away moves the focus to the cancellation without scrolling, never on the first load", () => {
    expect(src).toContain("if (seen.current === step) return;");
    expect(src).toContain("if (step) focusIfLost(panel.current, { preventScroll: true });");
  });

  it("source: the record dialog gives the focus to the answer only after its own record was saved or refused for good", () => {
    expect(src).toContain("finalFocus={recordAnswered(result, sent) ? answer : undefined}");
    expect(src).toContain("if (result?.ok || isFinalRefusal(result)) setDraft(null);");
    // Also when the refresh takes the form away with its dialog open. After the dialog's own return of the focus.
    expect(src).toContain("if (noted || stopped) queueMicrotask(() => answer.current?.focus());");
    expect(src).toMatch(/const ask = \(fd: FormData\) => \{[\s\S]{0,200}setSent\(null\);/);
  });

  it("a pressed submit button is never switched off while its form runs: aria-disabled and a click guard", () => {
    expect(src.match(/type="submit"/g)).toHaveLength(1);
    expect(src).toContain("aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()}");
    expect(src).not.toMatch(/\sloading=\{/);
  });
});
