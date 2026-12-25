import { describe, expect, it } from "vitest";
import { activityStart, changeAnswerBy, workingHoursAfter } from "../change-answer-time";

/** Doc 34 section 3.3: four hours counted from 09:00 to 21:00 in Dubai, or the start of the activity if that is sooner. */

const dubai = (text: string) => new Date(`${text.replace(" ", "T")}:00+04:00`);
const after = (text: string) => new Date(workingHoursAfter(dubai(text).getTime()));

describe("four working hours", () => {
  it.each([
    ["in the day", "2026-12-25 10:00", "2026-12-25 14:00"],
    ["the last moment that ends the same day", "2026-12-25 17:00", "2026-12-25 21:00"],
    ["across the close", "2026-12-25 17:01", "2026-12-26 09:01"],
    ["shortly before the close", "2026-12-25 20:30", "2026-12-26 12:30"],
    ["at the close", "2026-12-25 21:00", "2026-12-26 13:00"],
    ["at night", "2026-12-25 23:45", "2026-12-26 13:00"],
    ["just after midnight", "2026-12-26 00:10", "2026-12-26 13:00"],
    ["before the start of the day", "2026-12-25 08:59", "2026-12-25 13:00"],
    ["at the start of the day", "2026-12-25 09:00", "2026-12-25 13:00"],
    ["over the end of a year", "2026-12-31 20:00", "2027-01-01 12:00"],
  ])("%s", (_what, asked, due) => expect(after(asked)).toEqual(dubai(due)));
});

describe("near travel", () => {
  const asked = dubai("2026-12-25 10:00");
  const by = (start: string | null) => changeAnswerBy(asked, start ? dubai(start).getTime() : null);

  it("the start of the activity wins when it comes first", () => {
    expect(by("2026-12-25 12:30")).toEqual(dubai("2026-12-25 12:30"));
    expect(changeAnswerBy(dubai("2026-12-25 20:00"), dubai("2026-12-26 08:00").getTime())).toEqual(dubai("2026-12-26 08:00"));
  });

  it("a later start, no start and a start in the past leave the working hours", () => {
    for (const start of ["2026-12-25 14:01", "2026-12-26 09:00", null, "2026-12-25 09:30", "2026-12-25 10:00"]) expect(by(start), String(start)).toEqual(dubai("2026-12-25 14:00"));
  });
});

describe("the start of a booked activity", () => {
  it("reads the operator's minutes, then the booked time", () => {
    expect(activityStart("2026-12-25", 600, "4711@15:00")).toBe(dubai("2026-12-25 10:00").getTime());
    expect(activityStart("2026-12-25", 0, null)).toBe(dubai("2026-12-25 00:00").getTime());
    expect(activityStart("2026-12-25", null, "4711@15:00")).toBe(dubai("2026-12-25 15:00").getTime());
  });

  it("does not invent one", () => {
    for (const slot of [null, "", "Morning", "4711", "25:00"]) expect(activityStart("2026-12-25", null, slot), String(slot)).toBeNull();
  });
});
