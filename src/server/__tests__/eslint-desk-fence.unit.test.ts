import path from "node:path";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import desk from "../../../scripts/eslint-desk-fence.mjs";

/** The staff Desk fence (doc 31 §2.17): each door that is open, and the same import one file further. */

const cwd = process.cwd();
const linter = new Linter({ cwd });

function problems(file: string, code: string): string[] {
  const config = [{ files: ["**/*.ts", "**/*.tsx"], plugins: { desk }, rules: { "desk/fence": "error" as const } }];
  return linter.verify(code, config, { filename: path.join(cwd, file) }).map((m) => m.message);
}
const ok = (file: string, code: string) => expect(problems(file, code), `${file}: ${code}`).toEqual([]);
const no = (file: string, code: string, pattern: RegExp) => {
  const found = problems(file, code);
  expect(found, `${file}: ${code}`).toHaveLength(1);
  expect(found[0]).toMatch(pattern);
};

describe("desk/fence imports", () => {
  it("Desk screens stay in the admin console", () => {
    const code = `import { A } from "@/app/admin/_components/desk/a";`;
    ok("src/app/admin/(console)/desk/page.tsx", code);
    no("src/components/x.tsx", code, /admin console/);
    no("src/app/pay/page.tsx", `import { A } from "../admin/(console)/desk/a";`, /admin console/);
    no("src/components/x.tsx", `export * from "@/app/admin/_components/desk";`, /admin console/);
  });

  it("Desk services are for the console, themselves and the named files, each for the named modules", () => {
    const from = (m: string) => `import { x } from "@/server/staffdesk/${m}";`;
    ok("src/app/admin/_actions/desk.ts", from("desk-file.service"));
    ok("src/server/staffdesk/desk-file.service.ts", `import { x } from "./desk-access";`);
    ok("src/app/api/pay/view/route.ts", from("desk-pay-link.service"));
    ok("src/app/api/pay/email-code/route.ts", from("desk-contact.service"));
    no("src/app/api/pay/view/route.ts", from("desk-file.service"), /admin console only/);
    no("src/app/api/quote/route.ts", from("desk-pay-link.service"), /admin console only/);
    no("src/app/pay/page.tsx", from("desk-pay-link.service"), /admin console only/);
    ok("src/server/services/supplier-booking.service.ts", `import { readDeskLimits } from "../staffdesk/desk-limits";`);
    no("src/server/services/quote.service.ts", `import { readDeskLimits } from "../staffdesk/desk-limits";`, /admin console only/);
  });

  it("sees dynamic imports", () => {
    ok("src/server/jobs/booking-tick.ts", `const m = import("../staffdesk/desk-status.service");`);
    no("src/server/jobs/booking-tick.ts", `const m = import("../staffdesk/desk-file.service");`, /admin console only/);
  });

  it("staff authorisations are read by the engine and the Desk only", () => {
    const code = `import { x } from "../payments/staff-authorisation";`;
    ok("src/server/staffdesk/desk-commit.ts", code);
    ok("src/server/services/engine-saga.service.ts", code);
    ok("src/server/jobs/supplier-worker-job.ts", code);
    ok("src/server/payments/saga.ts", `import { x } from "./staff-authorisation";`);
    no("src/server/services/quote.service.ts", code, /staff authorisations/);
  });

  it("tests may reach in", () => {
    ok("src/server/payments/__tests__/x.test.ts", `import { x } from "../../staffdesk/desk-file.service";`);
  });
});

describe("desk/fence inside the Desk", () => {
  it("an authenticator code only in closeOrder and updateDeskLimits", () => {
    const service = `import { requireFreshTotp } from "../services/auth.service"; export const s = { async closeOrder(a) { await requireFreshTotp(a); } };`;
    ok("src/server/staffdesk/desk-checkout.service.ts", service);
    ok("src/server/staffdesk/desk-limits.ts", `export async function updateDeskLimits(a) { const { requireFreshTotp } = await import("../services/auth.service"); await requireFreshTotp(a); }`);
    expect(problems("src/server/staffdesk/desk-checkout.service.ts", service.replace("closeOrder", "start")).length).toBeGreaterThan(0);
    expect(problems("src/server/staffdesk/desk-approval.service.ts", service).length).toBeGreaterThan(0);
  });

  it("never the approval step-up or the test-only door", () => {
    expect(problems("src/server/staffdesk/desk-checkout.service.ts", `import { verifyStepUp } from "../services/approval.service";`).length).toBeGreaterThan(0);
    expect(problems("src/server/staffdesk/desk-checkout.service.ts", `const o = { allowInstantCheckout: "test-only" };`)).toHaveLength(1);
    expect(problems("src/server/staffdesk/desk-checkout.service.ts", `const o = { "allowInstantCheckout": "test-only" };`)).toHaveLength(1);
    // Outside the Desk the names are not this rule's business.
    ok("src/server/services/order.service.ts", `const o = { allowInstantCheckout: "test-only" };`);
  });
});
