import { describe, expect, it } from "vitest";
import { customerTimeslot } from "../timeslot";

describe("customerTimeslot", () => {
  it("shows only the time of a stored supplier slot reference", () => {
    expect(customerTimeslot("18@21:00")).toBe("21:00");
  });

  it("leaves other text as it is", () => {
    expect(customerTimeslot("21:00")).toBe("21:00");
    expect(customerTimeslot("21:00 sailing")).toBe("21:00 sailing");
    expect(customerTimeslot(null)).toBeNull();
  });
});
