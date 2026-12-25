import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NOTES_SHOWN, type ClientHistoryView, type TeamNote } from "@/server/staffdesk/after-sale-contracts";
import { dateKey } from "../../format";
import { ClientHistory, SameActivity } from "../client-history";
import { noteError, TeamNotes } from "../team-notes";
import { FILE_ID } from "./_view";

/** The client's history line, the same-activity warning and the folded notes (doc 34 §3.2). Static renders, synthetic data. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) => createElement("a", { href, ...rest }, children as never) };
});
vi.mock("@/app/admin/_actions/desk", () => ({ deskStatus: vi.fn(), updateDraft: vi.fn() }));
vi.mock("@/app/admin/_actions/desk-notes", () => ({ addTeamNote: vi.fn() }));

const html = (el: ReactElement) => renderToStaticMarkup(el).replaceAll("<!-- -->", "");
const words = (el: ReactElement) => html(el).replace(/<[^>]+>/g, "");
const year = Number(dateKey().slice(0, 4));

describe("client history", () => {
  const history = (over: Partial<ClientHistoryView> = {}, last: Partial<ClientHistoryView["last"]> = {}): ClientHistoryView => ({ count: 2, ...over, last: { title: "Test Tour", date: `${year}-12-12`, href: null, ...last } });
  const line = (v: ClientHistoryView | null) => h(ClientHistory, { history: v });

  it("says nothing for a new client", () => expect(html(line(null))).toBe(""));

  it.each([
    [1, "Booked once before."],
    [2, "Booked 2 times before."],
    [99, "Booked 99 times before."],
    [100, "Booked 99 or more times before."],
  ])("%i bookings", (count, start) => expect(words(line(history({ count })))).toBe(`${start} Last: Test Tour, 12 Dec.`));

  it("adds the year when it is not this one", () => expect(words(line(history({}, { date: `${year - 1}-03-05` })))).toContain(`5 Mar ${year - 1}.`));

  it("links the last booking only when the server gave a link", () => {
    expect(html(line(history()))).not.toContain("<a ");
    expect(html(line(history({}, { href: "/admin/desk/x" })))).toContain('href="/admin/desk/x"');
  });
});

describe("same activity", () => {
  it("names the booking, or sends the agent to a manager", () => {
    expect(html(h(SameActivity, { same: null }))).toBe("");
    const known = words(h(SameActivity, { same: { reference: "OUT-TEST-1" } }));
    expect(known).toContain("This client already has this activity on this date");
    expect(known).toContain("Booking OUT-TEST-1. Check with the client before you take payment.");
    expect(words(h(SameActivity, { same: { reference: null } }))).toContain("Ask a manager to check.");
  });
});

describe("team notes, folded", () => {
  const note = (i: number, text = `note ${i}`): TeamNote => ({ id: String(i), who: "Test Agent", at: "2026-12-25T08:00:00.000Z", text });
  const block = (notes: TeamNote[]) => h(TeamNotes, { fileId: FILE_ID, notes });

  it("is a closed button that says what it does", () => {
    const out = html(block([]));
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("aria-controls");
    expect(out).not.toContain("<textarea");
    expect(words(block([]))).toBe("Add a note for the team");
  });

  it("shows the count and the first line of the newest note", () => {
    expect(words(block([note(2, "Calls back at 18:00\nroom 12"), note(1)]))).toBe("Notes for the team (2)Calls back at 18:00");
  });

  it("does not claim an exact count when there are older notes", () => {
    const notes = Array.from({ length: NOTES_SHOWN + 1 }, (_, i) => note(i));
    expect(words(block(notes))).toContain(`Notes for the team (${NOTES_SHOWN}+)`);
  });

  it("says that the note was not saved, and why when that helps", () => {
    const refusal = (code: string, message = "x", fields?: Record<string, string>) => ({ ok: false, code, message, fields }) as Parameters<typeof noteError>[0];
    expect(noteError(refusal("unreachable"))).toBe("The note was not saved. Try again.");
    expect(noteError(refusal("error"))).toBe("The note was not saved. Try again.");
    expect(noteError(refusal("VALIDATION_FAILED", "x", { text: "Write something first" }))).toBe("The note was not saved. Write something first.");
    expect(noteError(refusal("not_your_file", "This booking is with a colleague."))).toMatch(/^The note was not saved\. \S/);
  });
});
