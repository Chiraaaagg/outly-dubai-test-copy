import { describe, expect, it } from "vitest";
import { CLAIMS, SUPPORT_HOURS_SHORT, WHATSAPP_HOURS_LINE } from "../claims";
import { supportHoursLine } from "../inquiry";

/**
 * Claims register (frontend review 140, build plan 07 §1.1 and §6.3).
 *
 * The "waiting for the owner" test fails while any row is `needs_owner`, so an
 * unsigned claim blocks the merge. The owner signed the payment statement and
 * the register on 2 Dec 2026 (O-1, O-2). Do not skip or relax the test; change
 * a row's status when the owner has decided.
 */

describe("claims register", () => {
  it("has rows", () => {
    expect(CLAIMS.length).toBeGreaterThan(0);
  });

  it("every row has an id, text, source and an ISO decision date", () => {
    for (const row of CLAIMS) {
      expect(row.id, JSON.stringify(row)).toMatch(/^[a-z0-9-]+$/);
      expect(row.text.trim(), row.id).not.toBe("");
      expect(row.source.trim(), row.id).not.toBe("");
      expect(row.decidedOn, row.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(row.decidedOn)), row.id).toBe(false);
    }
  });

  it("ids are unique", () => {
    const ids = CLAIMS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("no row is waiting for the owner (fails until O-1 and O-2 are signed)", () => {
    const waiting = CLAIMS.filter((r) => r.status === "needs_owner").map((r) => r.id);
    expect(waiting, `Owner sign-off needed for: ${waiting.join(", ")}`).toEqual([]);
  });
});

describe("support hours line (D-1: hours, never minutes)", () => {
  it("supportHoursLine() from the default SLA reads the same as SUPPORT_HOURS_SHORT", () => {
    expect(supportHoursLine()).toBe(SUPPORT_HOURS_SHORT);
  });

  it("no hours line carries a reply time", () => {
    for (const line of [supportHoursLine(), SUPPORT_HOURS_SHORT, WHATSAPP_HOURS_LINE]) {
      expect(line).not.toMatch(/\bmin(ute)?s?\b|\bhours?\b/i);
    }
  });
});
