import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecoveryForm } from "../recovery-form";

/**
 * The Help page's booking finder sends `/manage-booking?reference=…` (frontend
 * review 140, Batch 7; review K, B-3). The reference only fills the field: the
 * visitor still adds the contact and sends the form.
 */

// RecoveryForm's props parameter defaults to `{}`, so createElement cannot infer them; name the type.
type RecoveryProps = NonNullable<Parameters<typeof RecoveryForm>[0]>;
const Form = RecoveryForm as (props: RecoveryProps) => ReturnType<typeof RecoveryForm>;

const page = readFileSync(join(process.cwd(), "src/app/manage-booking/page.tsx"), "utf8");

describe("manage-booking reference from the URL", () => {
  it("prefills the reference field, upper-cased", () => {
    const html = renderToStaticMarkup(h(Form, { channels: ["email"], defaultReference: "out-123456" }));
    expect(html).toMatch(/<input[^>]*id="ref"[^>]*value="OUT-123456"|<input[^>]*value="OUT-123456"[^>]*id="ref"/);
  });

  it("leaves the field empty without one", () => {
    const html = renderToStaticMarkup(h(Form, { channels: ["email"] }));
    expect(html).not.toMatch(/value="OUT-/);
  });

  it("the page reads, trims and caps the search param and passes it on", () => {
    expect(page).toContain("searchParams: Promise<{ reference?: string | string[] }>");
    expect(page).toContain("raw?.trim().slice(0, MAX_REFERENCE_LENGTH).toUpperCase()");
    expect(page).toContain("<RecoveryForm channels={channels} defaultReference={reference} />");
  });

  it("takes the reference out of the address bar once it is in the field, and sends nothing", () => {
    const form = readFileSync(join(process.cwd(), "src/components/commerce/order-status/recovery-form.tsx"), "utf8");
    const effect = form.slice(form.indexOf("if (!defaultReference) return;"), form.indexOf("// Opened in place from a status page"));
    expect(effect).toContain('url.searchParams.delete("reference");');
    expect(effect).toContain("window.history.replaceState(");
    expect(effect).not.toMatch(/startRecovery|fetch\(/);
  });
});
