import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Field, type FieldProps } from "../field";

/**
 * Shared form field (frontend review 140, Batch 2 B2-2; preview C10): the
 * adapted import of cnippet-dev's Email Field with Error State (21st.dev
 * 25083) with the hint line of Label with Helper Text (25066). Pins the label,
 * the hint and error wiring, the "(optional)" mark in place of the "*", 16px
 * text at every width, the C10 focus ring, and the three control types.
 */

function render(over: Partial<FieldProps> = {}): string {
  return renderToStaticMarkup(
    h(Field, { id: "email", label: "Email", type: "email", required: true, ...over } as FieldProps),
  );
}

function controlClass(html: string, tag = "input"): string {
  const match = html.match(new RegExp(`<${tag}[^>]*class="([^"]*)"`));
  expect(match, `no <${tag}> with a class`).not.toBeNull();
  return match![1];
}

describe("Field", () => {
  it("puts the label above the control, tied by for and id", () => {
    const html = render();
    expect(html).toMatch(/<label[^>]*for="email"[^>]*>Email<\/label>/);
    expect(html).toMatch(/<input[^>]*id="email"/);
    expect(html.indexOf("<label")).toBeLessThan(html.indexOf("<input"));
  });

  it("generates an id when none is given, and still ties the label to the control", () => {
    const html = renderToStaticMarkup(h(Field, { label: "Name", required: true }));
    const forId = html.match(/<label[^>]*for="([^"]+)"/)?.[1];
    expect(forId).toBeTruthy();
    expect(html).toContain(`id="${forId}"`);
  });

  it("ties the hint to the control with aria-describedby", () => {
    const html = render({ hint: "Your voucher is emailed here." });
    expect(html).toMatch(/<p[^>]*id="email-hint"[^>]*>Your voucher is emailed here.<\/p>/);
    expect(html).toMatch(/<input[^>]*aria-describedby="email-hint"/);
  });

  it("shows the error with an icon and role=alert, marks the control invalid, and describes it", () => {
    const html = render({ hint: "Hint.", error: "Enter a valid email." });
    expect(html).toMatch(/<div role="alert"[^>]*id="email-error"/);
    expect(html).toMatch(/role="alert"[^>]*>.*<svg[^>]*aria-hidden="true".*Enter a valid email\./s);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="email-hint email-error"/);
    expect(controlClass(html)).toContain("border-danger");
  });

  it("has no alert and no invalid state without an error", () => {
    const html = render({ hint: "Hint." });
    expect(html).not.toContain('role="alert"');
    expect(html).not.toMatch(/aria-invalid="/);
  });

  it("keeps an aria-describedby id the caller passes", () => {
    const html = render({ error: "Wrong.", "aria-describedby": "summary" });
    expect(html).toMatch(/<input[^>]*aria-describedby="email-error summary"/);
  });

  it("marks fields that are not required as (optional), and never shows a * mark", () => {
    const optional = render({ required: false });
    expect(optional).toMatch(/<label[^>]*>Email<span[^>]*> \(optional\)<\/span><\/label>/);
    expect(optional).not.toMatch(/<input[^>]*required/);
    const required = render({ required: true });
    expect(required).not.toContain("(optional)");
    expect(required).toMatch(/<input[^>]*required=""/);
    for (const html of [optional, required]) {
      expect(html).not.toMatch(/>\s*\*\s*</);
      expect(html).not.toContain("text-destructive");
    }
  });

  it("renders 16px text at every width, 48px high, with the C10 focus ring", () => {
    const cls = controlClass(render());
    expect(cls).toContain("text-base");
    expect(cls).toContain("md:text-base");
    expect(cls).not.toContain("md:text-sm");
    expect(cls).toContain("h-12");
    expect(cls).not.toContain("h-9");
    expect(cls).toContain("rounded-[var(--radius-control)]");
    expect(cls).toContain("border-ink-300");
    // outline-none only together with its replacement.
    expect(cls).toContain("outline-none");
    expect(cls).toContain("focus-visible:border-ink-900");
    expect(cls).toContain("focus-visible:ring-[3px]");
    expect(cls).toContain("focus-visible:ring-sun-500/40");
    expect(cls).not.toContain("dark:");
  });

  it("passes through autoComplete, inputMode, name, type and required", () => {
    const html = render({ autoComplete: "email", inputMode: "email", name: "email" });
    expect(html).toMatch(/<input[^>]*type="email"/);
    expect(html).toMatch(/<input[^>]*name="email"/);
    expect(html).toMatch(/<input[^>]*autoComplete="email"/i);
    expect(html).toMatch(/<input[^>]*inputMode="email"/i);
    expect(html).toMatch(/<input[^>]*required=""/);
  });

  it("renders a textarea with the same wiring", () => {
    const html = renderToStaticMarkup(
      h(Field, { as: "textarea", id: "note", label: "Note", hint: "Anything we should know.", rows: 3 }),
    );
    expect(html).toMatch(/<label[^>]*for="note"/);
    expect(html).toMatch(/<textarea[^>]*id="note"/);
    expect(html).toMatch(/<textarea[^>]*aria-describedby="note-hint"/);
    expect(html).toMatch(/<textarea[^>]*rows="3"/);
    const cls = controlClass(html, "textarea");
    expect(cls).toContain("text-base");
    expect(cls).not.toContain("md:text-sm");
    expect(html).toContain("(optional)");
  });

  it("renders a native select with its options and the same look", () => {
    const html = renderToStaticMarkup(
      h(
        Field,
        { as: "select", id: "meals", label: "Meals", error: "Choose one.", defaultValue: "Jain" },
        h("option", { value: "None" }, "No preference"),
        h("option", { value: "Jain" }, "Jain"),
      ),
    );
    expect(html).toMatch(/<label[^>]*for="meals"/);
    expect(html).toMatch(/<select[^>]*id="meals"/);
    expect(html).toMatch(/<select[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<select[^>]*aria-describedby="meals-error"/);
    expect(html).toContain(">No preference</option>");
    const cls = controlClass(html, "select");
    expect(cls).toContain("h-12");
    expect(cls).toContain("text-base");
    // The select is in its error state here, so the danger ring replaces the sun ring.
    expect(cls).toContain("focus-visible:ring-danger/20");
  });

  it("does not wrap a single field in an unnamed group", () => {
    expect(render()).not.toContain('role="group"');
  });
});

describe("field.tsx provenance (source-pinned)", () => {
  const src = readFileSync(join(process.cwd(), "src/components/ui/field.tsx"), "utf8");

  it("names both 21st.dev sources, the reference copies and the licence basis", () => {
    expect(src).toContain("demo id 25083");
    expect(src).toContain("demo id 25066");
    expect(src).toContain("docs/21st-dev/vendor/v-label-15-cnippet-dev.tsx.txt");
    expect(src).toContain("docs/21st-dev/vendor/label-helper-text-cnippet-dev.tsx.txt");
    expect(src).toContain("owner's Pro licence");
  });

  it("says it is not the shadcn Field, so nobody merges them", () => {
    expect(src).toContain("NOT the shadcn Field");
    expect(src).toContain("src/components/ui/shadcn/field.tsx");
  });

  it("adds no new package", () => {
    const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    for (const spec of imports) {
      expect(["react", "lucide-react"].includes(spec) || spec.startsWith("@/")).toBe(true);
    }
  });
});
