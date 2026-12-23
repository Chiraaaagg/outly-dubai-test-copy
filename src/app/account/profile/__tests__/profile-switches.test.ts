import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Profile communication switches (frontend review 140, package B6-3, pick 28;
 * FR-51). The form is a client component that needs the app provider and the
 * server actions, so it is pinned on the source: the switches are the shared
 * `Switch` (44px, visible focus, readable off state, tested in
 * `components/ui/__tests__/switch.test.ts`), and the card does not promise
 * "immediately" beside a Save button. What is saved is unchanged.
 */
const src = readFileSync(join(process.cwd(), "src/app/account/profile/profile-form.tsx"), "utf8");
const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("profile preference switches", () => {
  it("use the shared Switch, named by the row label and described by its hint", () => {
    expect(code).toContain('import { Switch } from "@/components/ui/switch";');
    expect(code).toContain("<Switch");
    expect(code).toContain("aria-labelledby={`${id}-label`}");
    expect(code).toContain("aria-describedby={`${id}-hint`}");
    expect(code).toContain("<label htmlFor={id}");
  });

  it("drop the hidden checkbox and the 1.5:1 off track", () => {
    expect(code).not.toContain('type="checkbox"');
    expect(code).not.toContain("bg-ink-300");
  });

  it("do not say 'immediately' next to the Save button", () => {
    expect(code).not.toMatch(/immediately/i);
    expect(code).toContain("Save preferences");
  });

  it("still save the same three preferences through the same action", () => {
    expect(code).toContain("updatePreferencesAction(prefs)");
    for (const key of ["whatsappTransactional", "whatsappMarketing", "email"]) expect(code).toContain(`key: "${key}"`);
  });
});
