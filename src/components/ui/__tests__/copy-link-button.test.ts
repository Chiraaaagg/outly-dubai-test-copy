import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CopyLinkButton, shareOrCopy, type ShareDeps } from "@/components/ui/copy-link-button";

/**
 * Copy Button by cubby-ui (owner pick 31), adapted as the saved list's
 * "Share this list" (plan 11, package B7-3): share sheet where the browser
 * has one, copy otherwise, success only when it worked, a plain message when
 * it did not.
 */

const abort = () => Object.assign(new Error("closed"), { name: "AbortError" });

describe("shareOrCopy", () => {
  const url = "https://x.test/saved?items=a";

  it("uses the share sheet first when asked and available", async () => {
    const calls: string[] = [];
    const deps: ShareDeps = {
      share: async (d) => void calls.push(`share:${d.url}`),
      writeText: async () => void calls.push("write"),
    };
    expect(await shareOrCopy(url, { preferShare: true, title: "T" }, deps)).toBe("shared");
    expect(calls).toEqual([`share:${url}`]);
  });

  it("treats a closed share sheet as cancelled, not failed, and does not copy", async () => {
    let wrote = false;
    const deps: ShareDeps = {
      share: async () => {
        throw abort();
      },
      writeText: async () => {
        wrote = true;
      },
    };
    expect(await shareOrCopy(url, { preferShare: true }, deps)).toBe("cancelled");
    expect(wrote).toBe(false);
  });

  it("copies when the share sheet fails for another reason", async () => {
    const deps: ShareDeps = {
      share: async () => {
        throw new Error("NotAllowedError");
      },
      writeText: async () => undefined,
    };
    expect(await shareOrCopy(url, { preferShare: true }, deps)).toBe("copied");
  });

  it("copies straight away without a share sheet, or when share is not preferred", async () => {
    expect(await shareOrCopy(url, { preferShare: true }, { writeText: async () => undefined })).toBe("copied");
    let shared = false;
    const deps: ShareDeps = { share: async () => void (shared = true), writeText: async () => undefined };
    expect(await shareOrCopy(url, { preferShare: false }, deps)).toBe("copied");
    expect(shared).toBe(false);
  });

  it("falls back to the legacy copy when the Clipboard API refuses", async () => {
    let copied = "";
    const deps: ShareDeps = {
      writeText: async () => {
        throw new Error("denied");
      },
      legacyCopy: (t) => {
        copied = t;
        return true;
      },
    };
    expect(await shareOrCopy(url, {}, deps)).toBe("copied");
    expect(copied).toBe(url);
  });

  it("reports failure when nothing worked, never success", async () => {
    expect(await shareOrCopy(url, {}, {})).toBe("failed");
    const deps: ShareDeps = {
      writeText: async () => {
        throw new Error("denied");
      },
      legacyCopy: () => false,
    };
    expect(await shareOrCopy(url, {}, deps)).toBe("failed");
    expect(
      await shareOrCopy(url, {}, {
        legacyCopy: () => {
          throw new Error("no document");
        },
      }),
    ).toBe("failed");
  });
});

describe("CopyLinkButton markup", () => {
  const html = renderToStaticMarkup(h(CopyLinkButton, { content: "https://x.test/saved", label: "Share this list" }));

  it("is a type=button with the visible label as its name, and no tooltip", () => {
    expect(html).toMatch(/<button type="button"/);
    expect(html).toContain("Share this list");
    expect(html).not.toContain("aria-label=");
    expect(html).not.toContain("title=");
  });

  it("is 44px tall (the repository's md button)", () => {
    expect(html).toContain("min-h-11");
  });

  it("keeps a status region mounted beside the button, not inside it", () => {
    expect(html).toMatch(/<\/button><span role="status" class="sr-only"><\/span>$/);
  });

  it("hides the icon stack from screen readers", () => {
    expect(html).toMatch(/data-slot="copy-button-stack"[^>]*aria-hidden="true"/);
  });

  it("keeps the icon and the label side by side in one row", () => {
    expect(html).toMatch(/<span class="inline-flex items-center justify-center gap-2"><span data-slot="copy-button-stack"[\s\S]*<\/span><\/span>Share this list<\/span>/);
  });

  it("starts idle: no failure box, not disabled", () => {
    expect(html).not.toContain("copy-link-fallback");
    expect(html).not.toContain("aria-disabled");
    expect(html).not.toMatch(/\sdisabled=""/);
  });
});

describe("CopyLinkButton source", () => {
  const src = readFileSync(join(process.cwd(), "src/components/ui/copy-link-button.tsx"), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  it("uses lucide, not the source's hugeicons", () => {
    expect(code).toContain('from "lucide-react"');
    expect(code).not.toContain("hugeicons");
  });

  it("moves only under motion-safe and never blurs", () => {
    expect(code).not.toMatch(/blur/);
    for (const m of code.match(/[\w:-]*scale-50/g) ?? []) expect(m).toBe("motion-safe:scale-50");
  });

  it("keeps focus while copied: aria-disabled and a click guard, never the disabled attribute", () => {
    expect(code).toContain("aria-disabled={done || undefined}");
    expect(code).toContain('if (state === "copied" || state === "shared") return;');
    expect(code).not.toMatch(/\sdisabled=\{/);
  });

  it("shows a plain message with the link on failure", () => {
    expect(code).toContain("The link couldn&apos;t be copied. Copy it from here:");
    expect(code).toMatch(/readOnly\s+value=\{lastUrl\}/);
  });

  it("carries the provenance header", () => {
    expect(src).toContain("https://21st.dev/@cubby-ui/components/copy-button");
    expect(src).toContain("docs/21st-dev/vendor/copy-button-cubby-ui.tsx.txt");
  });
});
