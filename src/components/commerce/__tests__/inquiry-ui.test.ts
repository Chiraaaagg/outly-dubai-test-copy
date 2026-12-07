import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentCard, HowItWorks, InquiryTrack, NextSteps, ResponsePromise, inquiryStageSentence } from "../inquiry-ui";
import { STAGES } from "@/lib/inquiry-stages";
import { HOW_BOOKING_WORKS, SUPPORT_HOURS_SHORT } from "@/lib/claims";
import type { Agent } from "@/lib/types";

/**
 * Inquiry pieces state only what the server returned (frontend review 140,
 * FR-8, FR-15; build plan 07 B1-5): no invented person or time, nothing
 * marked done before it happened, no "online" dot, the support hours instead
 * of a reply-time figure. Batch 4 B4-3 (P16, FR-43): the next steps are a
 * plain list, and the tracker says its stage in words. Synthetic agent only.
 */

const AGENT: Agent = {
  id: "ag-test",
  name: "Test Person",
  initials: "TP",
  role: "Dubai trip specialist",
  languages: ["English"],
  shift: "GST",
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");

describe("NextSteps", () => {
  const html = renderToStaticMarkup(createElement(NextSteps, { whatsappConsent: false }));
  const plain = text(html);

  it("is the four P16 steps, as a plain ordered list", () => {
    expect(plain).toContain("We received your inquiry.");
    expect(plain).toContain("We check with the operator.");
    expect(plain).toContain("You get one total price.");
    expect(plain).toContain("You pay only if you’re happy.");
    expect(html).toMatch(/^<ol[^>]*list-decimal/);
    expect(html.match(/<li\b/g)).toHaveLength(4);
  });

  it("with no agent: no name, no time, no WhatsApp", () => {
    expect(plain).not.toMatch(/Reply by/);
    expect(plain).not.toMatch(/WhatsApp/);
    expect(plain).not.toMatch(/Test|Jyoti/);
    expect(plain).not.toMatch(/\b\d{1,2}:\d{2}\b/);
  });

  it("marks nothing as done and claims nothing was sent", () => {
    expect(plain).not.toMatch(/Sent now|Acknowledgement/i);
    expect(html).not.toContain("color-success");
    expect(html).not.toMatch(/lucide-circle-check|lucide-check|<svg/);
    expect(html).not.toContain("rounded-full");
  });

  it("drops the unbacked lines", () => {
    expect(plain).not.toMatch(/Usually three options/i);
    expect(plain).not.toMatch(/all-in/i);
    expect(plain).not.toMatch(/two minutes/i);
  });

  it("leaves the hours and any reply time to the confirmation's summary block", () => {
    expect(plain).not.toContain(SUPPORT_HOURS_SHORT);
    const withConsent = text(renderToStaticMarkup(createElement(NextSteps, { whatsappConsent: true })));
    expect(withConsent).not.toMatch(/WhatsApp/);
    const withDeadline = text(
      renderToStaticMarkup(createElement(NextSteps, { deadline: new Date("2026-11-02T08:30:00.000Z"), whatsappConsent: false })),
    );
    expect(withDeadline).not.toMatch(/Reply by|GST/);
  });

  it("uses a first name only when one is passed in", () => {
    const named = text(renderToStaticMarkup(createElement(NextSteps, { agentName: "Test", whatsappConsent: false })));
    expect(named).toContain("Test checks with the operator.");
    expect(named).not.toContain("We check with the operator.");
  });
});

describe("InquiryTrack", () => {
  it("says the stage in words: step n of 4", () => {
    expect(inquiryStageSentence("new")).toBe("Step 1 of 4: received");
    expect(inquiryStageSentence("assigned")).toBe("Step 1 of 4: received");
    expect(inquiryStageSentence("contacted")).toBe("Step 2 of 4: checking with the operator");
    expect(inquiryStageSentence("quoted")).toBe("Step 3 of 4: options sent");
    expect(inquiryStageSentence("negotiating")).toBe("Step 3 of 4: options sent");
    expect(inquiryStageSentence("payment_pending")).toBe("Step 4 of 4: confirm and pay");
    expect(STAGES).toHaveLength(4);
  });

  it("renders the sentence as text and hides the colour bar from screen readers", () => {
    const html = renderToStaticMarkup(createElement(InquiryTrack, { status: "contacted" }));
    expect(text(html)).toContain("Step 2 of 4: checking with the operator");
    expect(html).toMatch(/<div aria-hidden="true"[^>]*grid-cols-4/);
    // No truncated stage labels left to tell apart by colour.
    expect(html).not.toContain("truncate");
  });
});

describe("AgentCard", () => {
  it("has no online dot and no reply time without a deadline", () => {
    const html = renderToStaticMarkup(createElement(AgentCard, { agent: AGENT }));
    expect(html).not.toMatch(/online/i);
    expect(html).not.toContain("<svg viewBox=\"0 0 112 112\"");
    expect(text(html)).not.toMatch(/Will message you by/);
    expect(text(html)).toContain("Test Person");
  });

  it("shows the reply time only when a deadline is passed", () => {
    const html = renderToStaticMarkup(createElement(AgentCard, { agent: AGENT, deadline: new Date("2026-11-02T08:30:00.000Z") }));
    expect(text(html)).toMatch(/Will message you by .*GST/);
    expect(html).not.toMatch(/online/i);
  });
});

describe("ResponsePromise", () => {
  it("is the hours, with no reply-time figure", () => {
    const plain = text(renderToStaticMarkup(createElement(ResponsePromise, {})));
    expect(plain).toContain(`Free to enquire · we reply ${SUPPORT_HOURS_SHORT}`);
    expect(plain).not.toMatch(/\d+ ?min/);
    expect(plain).not.toMatch(/opens at/);
  });
});

describe("HowItWorks", () => {
  it("renders the owner's three steps and none of the old promises", () => {
    const plain = text(renderToStaticMarkup(createElement(HowItWorks, { cta: false })));
    for (const step of HOW_BOOKING_WORKS) {
      expect(plain).toContain(step.lead);
      if (step.rest) expect(plain).toContain(step.rest);
    }
    expect(plain).not.toMatch(/named person/i);
    expect(plain).not.toMatch(/30 minutes/);
    expect(plain).not.toMatch(/all-in/i);
  });
});
