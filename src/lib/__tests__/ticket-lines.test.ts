import { describe, expect, it } from "vitest";
import { AFTER_TICKET_LINE_DEFAULT, AFTER_TICKET_LINE_MAX, CHANGE_LINE_CHAT, CHANGE_LINE_EMAIL, CHANGE_LINE_EMAIL_ONLY, isPlainLine } from "../ticket-lines";

/** The closing lines of the ticket messages (doc 34 §3.6). */

describe("ticket lines", () => {
  it("our own lines pass our own rule, and the default fits the field", () => {
    for (const line of [CHANGE_LINE_CHAT, CHANGE_LINE_EMAIL, CHANGE_LINE_EMAIL_ONLY, AFTER_TICKET_LINE_DEFAULT]) {
      expect(isPlainLine(line), line).toBe(true);
      expect(line).not.toMatch(/[–—]/);
    }
    expect(AFTER_TICKET_LINE_DEFAULT.length).toBeLessThanOrEqual(AFTER_TICKET_LINE_MAX);
  });

  it("ordinary punctuation is fine", () => {
    for (const line of ["", "Open 10 a.m. to 6 p.m. every day.", "From 2.5 hours... ask us!", "Desert & dinner? We'll plan it (really)."]) expect(isPlainLine(line), line).toBe(true);
  });

  it("refuses a line break, a link and markup", () => {
    for (const line of [
      "One\ntwo", "One\r\ntwo", "One\u2028two",
      "See https://example.test/x", "See HTTP://EXAMPLE", "See www.example", "Go to outlyy.com", "Go to bit.ly/abc", "Write to test@example.test", "wa.me/1555",
      "<b>Hello</b>", "*Hello*", "_Hello_", "[Hello](x)", "`Hello`",
    ]) expect(isPlainLine(line), line).toBe(false);
  });
});
