import path from "node:path";

/**
 * ESLint rule `desk/fence` (doc 31 §2.17, §2.26): keeps the staff Desk apart from
 * the public site, and keeps the approval and authenticator rules in one place.
 *
 * It is one rule of its own, not another `no-restricted-imports` block: in flat
 * config a later block replaces the options of an earlier one, so a fence built that
 * way could silently switch off the repository or Prisma boundary (or be switched
 * off by them). It also sees `import()`, which `no-restricted-imports` does not.
 *
 *  1. The two Desk screen folders are imported only from `src/app/admin/**`.
 *  2. `src/server/staffdesk/**` is imported only from `src/app/admin/**`, from itself,
 *     and by the files in `SERVICE_EXCEPTIONS`, each for the modules named there.
 *  3. `src/server/payments/staff-authorisation.ts` is imported only by the engine
 *     files in `AUTHORISATION_IMPORTERS` and the Desk.
 *  4. Inside `src/server/staffdesk/**`: no authenticator re-check except in
 *     `closeOrder` and `updateDeskLimits`, no approval step-up, and never the test-only
 *     door of `createOrder`.
 *
 * Adding an entry below widens what can reach staff code. Review it as such.
 */

const DESK_UI = /^src\/app\/admin\/(\(console\)|_components)\/desk(\/|$)/;
const DESK_SERVER = /^src\/server\/staffdesk\//;
const ADMIN = /^src\/app\/admin\//;
const STAFF_AUTHORISATION = /^src\/server\/payments\/staff-authorisation$/;
const TEST = /(^|\/)__tests__\/|\.test\.[cm]?tsx?$/;

/** Who outside the console may import which Desk module. */
const SERVICE_EXCEPTIONS = [
  // The client's payment page: the link itself and the email code on it.
  { importer: /^src\/app\/api\/pay\//, modules: ["desk-pay-link.service", "desk-contact.service"] },
  // The minute tick closes ended links and raises the timed alerts.
  { importer: /^src\/server\/jobs\/booking-tick\.ts$/, modules: ["desk-pay-link.service", "desk-status.service"] },
  // An agent opens the ticket of their own booking file.
  { importer: /^src\/server\/services\/capability\.service\.ts$/, modules: ["desk-access", "desk-actor"] },
  // The staff share of the supplier read budget comes from the Desk limits.
  { importer: /^src\/server\/services\/supplier-booking\.service\.ts$/, modules: ["desk-limits"] },
];

const AUTHORISATION_IMPORTERS = [
  /^src\/server\/services\/engine-saga\.service\.ts$/,
  /^src\/server\/jobs\/supplier-worker-job\.ts$/,
  /^src\/server\/payments\/saga\.ts$/,
  /^src\/app\/api\/jobs\/supplier-reconcile\/route\.ts$/,
];

/** The function each file may use the authenticator re-check in. */
const REAUTH_PLACES = {
  "src/server/staffdesk/desk-checkout.service.ts": "closeOrder",
  "src/server/staffdesk/desk-limits.ts": "updateDeskLimits",
};

/** The repository path an import names, without extension; null for a package. */
function targetOf(source, file) {
  let target;
  if (source.startsWith("@/")) target = path.posix.join("src", source.slice(2));
  else if (source.startsWith(".")) target = path.posix.normalize(path.posix.join(path.posix.dirname(file), source));
  else return null;
  return target.replace(/\.(ts|tsx|js|mjs)$/, "");
}

/** Why `file` may not import `target`, or null. Exported for its test. */
export function fenceProblem(file, target) {
  if (DESK_UI.test(target) && !ADMIN.test(file)) return "Desk screens are part of the admin console only (doc 31 §2.17).";
  if (DESK_SERVER.test(target) && !DESK_SERVER.test(file) && !ADMIN.test(file)) {
    const name = target.replace(DESK_SERVER, "");
    if (!SERVICE_EXCEPTIONS.some((e) => e.importer.test(file) && e.modules.includes(name))) return "Staff Desk code is for the admin console only (doc 31 §2.17). See scripts/eslint-desk-fence.mjs.";
  }
  if (STAFF_AUTHORISATION.test(target) && !DESK_SERVER.test(file) && !AUTHORISATION_IMPORTERS.some((r) => r.test(file))) {
    return "Only the booking engine and the Desk read staff authorisations (doc 31 §2.2).";
  }
  return null;
}

/** The names of the functions and methods around a node, innermost first. */
function enclosingNames(node) {
  const names = [];
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === "FunctionDeclaration" && n.id) names.push(n.id.name);
    if ((n.type === "Property" || n.type === "MethodDefinition") && n.key?.type === "Identifier") names.push(n.key.name);
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier") names.push(n.id.name);
  }
  return names;
}

/** @type {import("eslint").Rule.RuleModule} */
const fence = {
  meta: { type: "problem", schema: [], docs: { description: "Keeps staff Desk code out of the public site, and its approval rules in one place" } },
  create(context) {
    const file = path.relative(context.cwd, context.filename).split(path.sep).join("/");
    if (TEST.test(file)) return {};

    const checkImport = (source) => {
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      const target = targetOf(source.value, file);
      const problem = target && fenceProblem(file, target);
      if (problem) context.report({ node: source, message: problem });
    };
    const listeners = {
      ImportDeclaration: (n) => checkImport(n.source),
      ExportNamedDeclaration: (n) => checkImport(n.source),
      ExportAllDeclaration: (n) => checkImport(n.source),
      ImportExpression: (n) => checkImport(n.source),
    };
    if (!DESK_SERVER.test(file)) return listeners;

    const allowedIn = Object.hasOwn(REAUTH_PLACES, file) ? REAUTH_PLACES[file] : null;
    const report = (node, message) => context.report({ node, message });
    const checkName = (node, name) => {
      if (name === "allowInstantCheckout") report(node, "The test-only door of createOrder is never used by the Desk (doc 31 §2.2).");
      if (name === "verifyStepUp") report(node, "A Desk step never asks for the approval step-up (owner, 23 December 2026).");
      if (name === "requireFreshTotp") {
        const inImport = node.parent?.type === "ImportSpecifier";
        if (!allowedIn || (!inImport && !enclosingNames(node).includes(allowedIn))) {
          report(node, "A Desk step never asks for an authenticator code; only closeOrder and updateDeskLimits do (owner, 23 December 2026).");
        }
      }
    };
    return {
      ...listeners,
      Identifier: (n) => checkName(n, n.name),
      Literal: (n) => {
        // `opts["allowInstantCheckout"]` and `{ "allowInstantCheckout": ... }`
        const isKey = (n.parent?.type === "MemberExpression" && n.parent.property === n) || (n.parent?.type === "Property" && n.parent.key === n);
        if (isKey && typeof n.value === "string") checkName(n, n.value);
      },
    };
  },
};

export default { rules: { fence } };
