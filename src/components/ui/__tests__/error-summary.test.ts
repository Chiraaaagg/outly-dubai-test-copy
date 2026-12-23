import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorSummary, type ErrorSummaryItem } from "../error-summary";

/**
 * Shared error summary (plan 10 wave 2B, B2-4): one copy for the inquiry
 * form, the contact page and the inquiry tracker. Pins the copy, one link per
 * field pointing at its control's id, and that it is not a live region (each
 * field's own error line is the one announced).
 */

const render = (items: ErrorSummaryItem[]) => renderToStaticMarkup(h(ErrorSummary, { items }));

const EMAIL: ErrorSummaryItem = { id: "contact-email", label: "Email", message: "Enter a valid email address" };
const NAME: ErrorSummaryItem = { id: "contact-name", label: "Name", message: "Enter your name" };

describe("ErrorSummary", () => {
  it("renders nothing when there are no errors", () => {
    expect(render([])).toBe("");
  });

  it("says 'this detail' for one error and 'these details' for more", () => {
    expect(render([EMAIL])).toContain("Check this detail before you continue");
    expect(render([NAME, EMAIL])).toContain("Check these details before you continue");
  });

  it("links each error to its control, in order, as 'label: message'", () => {
    const html = render([NAME, EMAIL]);
    const links = [...html.matchAll(/<a href="#([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
    expect(links).toEqual([
      ["contact-name", "Name: Enter your name"],
      ["contact-email", "Email: Enter a valid email address"],
    ]);
  });

  it("is not a live region", () => {
    const html = render([EMAIL]);
    expect(html).not.toMatch(/role="alert"|aria-live/);
  });
});
