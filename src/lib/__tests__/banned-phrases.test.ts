import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BANNED_ALLOW, BANNED_PHRASES } from "../claims";

/**
 * Banned-phrase gate (frontend review 140, FR-15; build plan 07 §1.6, B1-0).
 *
 * Reads customer-facing source with comments removed and fails on:
 *  - any `BANNED_PHRASES` match not covered by a `BANNED_ALLOW` row
 *    (same file and phrase id);
 *  - an allow-list row that no longer matches anything;
 *  - "Instant confirmation" (or `<InstantBadge`) in a file that is not in
 *    `INSTANT_CONFIRMATION_FILES`, or a listed file that does not call
 *    `isInstantConfirmation`;
 *  - the mock agent roster (`agents`, `assignAgent` from `lib/inquiry`)
 *    imported anywhere but the mock API, `/design-system` and the fixture.
 *
 * Source scan only: listing text from the database is data (B-2) and is
 * checked by the browser specs on template-owned text.
 */

const root = process.cwd();
const toRel = (abs: string) => relative(root, abs).split(sep).join("/");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function walk(dirRel: string, skipDir: (rel: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dirRel))) {
    const rel = `${dirRel}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) {
      if (!skipDir(rel)) out.push(...walk(rel, skipDir));
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(rel);
    }
  }
  return out;
}

const SCANNED: string[] = [
  ...walk("src/app", (d) => ["src/app/admin", "src/app/api", "src/app/design-system"].includes(d) || d.endsWith("/__tests__")),
  ...walk("src/components", (d) => d === "src/components/ui/shadcn" || d.endsWith("/__tests__")),
  "src/lib/cta.ts",
  "src/lib/whatsapp.ts",
  "src/lib/inquiry.ts",
  "src/lib/search.ts",
  "src/lib/data/categories.ts",
  "src/lib/data/collections.ts",
  "src/lib/data/combos.ts",
  "src/lib/data/landing-pages.ts",
  "src/lib/data/legal.ts",
];

/**
 * Removes every comment, keeping line breaks so line numbers still match.
 * Uses the TypeScript parser, so "//" inside strings, URLs, regular
 * expressions and JSX text is left alone.
 */
function stripComments(rel: string, text: string): string {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const ranges: ts.CommentRange[] = [];
  const seen = new Set<number>();
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sf);
    if (children.length) {
      children.forEach(visit);
      return;
    }
    // JSX text is literal page text; its leading characters are not trivia.
    if (node.kind === ts.SyntaxKind.JsxText) return;
    // Trailing ranges are comments on the same line as the previous token; leading ranges start after a line break.
    for (const r of [...(ts.getTrailingCommentRanges(text, node.pos) ?? []), ...(ts.getLeadingCommentRanges(text, node.pos) ?? [])]) {
      if (!seen.has(r.pos)) {
        seen.add(r.pos);
        ranges.push(r);
      }
    }
  };
  visit(sf);
  const chars = text.split("");
  for (const r of ranges) for (let i = r.pos; i < r.end; i++) if (chars[i] !== "\n") chars[i] = " ";
  return chars.join("");
}

/** Whitespace runs (line breaks and JSX indentation included) collapse to one space; `lineAt[i]` maps back. */
function flatten(code: string): { flat: string; lineAt: number[] } {
  let flat = "";
  const lineAt: number[] = [];
  let line = 1;
  let inSpace = false;
  for (const ch of code) {
    if (/\s/.test(ch)) {
      if (!inSpace) {
        flat += " ";
        lineAt.push(line);
        inSpace = true;
      }
      if (ch === "\n") line++;
    } else {
      flat += ch;
      lineAt.push(line);
      inSpace = false;
    }
  }
  return { flat, lineAt };
}

const globalOf = (re: RegExp) => new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);

type Hit = { file: string; id: string; line: number; text: string };

const code = new Map<string, ReturnType<typeof flatten>>();
for (const file of SCANNED) code.set(file, flatten(stripComments(file, read(file))));

const hits: Hit[] = [];
for (const [file, { flat, lineAt }] of code) {
  for (const b of BANNED_PHRASES) {
    for (const m of flat.matchAll(globalOf(b.pattern))) {
      hits.push({ file, id: b.id, line: lineAt[m.index ?? 0], text: m[0] });
    }
  }
}

const allowed = (h: Hit) => BANNED_ALLOW.some((a) => a.file === h.file && a.id === h.id);
const fmt = (h: Hit) => `${h.file}:${h.line} [${h.id}] "${h.text}"`;

describe("banned phrases in customer-facing source", () => {
  it("scans the expected surfaces", () => {
    expect(SCANNED.length).toBeGreaterThan(50);
    expect(SCANNED).toContain("src/app/layout.tsx");
    expect(SCANNED.some((f) => f.startsWith("src/app/admin/") || f.startsWith("src/app/api/") || f.startsWith("src/app/design-system/"))).toBe(false);
    expect(SCANNED.some((f) => f.includes("/__tests__/"))).toBe(false);
  });

  it("strips comments but keeps strings, URLs and JSX text", () => {
    const src = [
      "// most trusted",
      "/* selling fast */",
      'const a = "https://example.org"; // in demand',
      "const b = <p>Bestseller {/* price lock */} here</p>;",
    ].join("\n");
    const out = stripComments("x.tsx", src);
    expect(out).not.toMatch(/most trusted|selling fast|in demand|price lock/);
    expect(out).toContain('"https://example.org"');
    expect(out).toContain("Bestseller");
    expect(out.split("\n")).toHaveLength(4);
  });

  it("every phrase has a unique id and a reason", () => {
    const ids = BANNED_PHRASES.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of BANNED_PHRASES) expect(b.why.trim(), b.id).not.toBe("");
  });

  it("catches the reworded claims from the batch 1 review (S-1 to S-8) and leaves honest neighbours alone", () => {
    const byId = (id: string) => {
      const b = BANNED_PHRASES.find((x) => x.id === id);
      expect(b, id).toBeDefined();
      return b!.pattern;
    };
    const caught: [string, string][] = [
      ["coordinator", "arranged over WhatsApp with a coordinator"],
      ["coordinator", "Tell your coordinator the plan"],
      ["coordinator", "Our coordinators brief the crew"],
      ["coordinator", "coordinated by one person so the timings work"],
      ["within-minutes", "tickets by email within minutes"],
      ["within-minutes", "usually within a few minutes of the operator confirming"],
      ["review-form", "our review form asks every guest"],
      ["in-writing-on-voucher", "We confirm it in writing on your voucher"],
      ["saving-figure", "a family of four usually saves ₹4,000–₹7,000"],
      ["saving-figure", "saves you about AED 150"],
      ["beats-separate", "it will still usually beat booking each piece separately"],
      ["walk-up-higher", "The equivalent walk-up price at the counter is higher"],
      ["most-common-booking", "The single most common OUTLYY booking is"],
      ["ninety-seconds", "That takes about ninety seconds on this page."],
      ["kitchen-confirmed", "suppliers who have confirmed it with their kitchen"],
    ];
    for (const [id, text] of caught) expect(text, id).toMatch(byId(id));

    const honest: [string, string][] = [
      ["coordinator", "Message us on WhatsApp and we brief the crew."],
      ["coordinator", "well-coordinated"],
      ["within-minutes", "about ten minutes' walk"],
      ["within-minutes", "By email and on your booking page once the operator confirms."],
      ["saving-figure", "You save ₹1,280"],
      ["review-form", "Write a review"],
      ["walk-up-higher", "against a walk-up rate that exists only in July"],
      ["most-common-booking", "The single most common complaint about Dubai activity bookings"],
      ["kitchen-confirmed", "we confirm it with the operator"],
    ];
    for (const [id, text] of honest) expect(text, id).not.toMatch(byId(id));
  });

  it("no banned phrase outside the allow-list", () => {
    expect(hits.filter((h) => !allowed(h)).map(fmt)).toEqual([]);
  });

  it("every allow-list row names a scanned file, a known phrase and a reason, and still matches", () => {
    const ids = new Set(BANNED_PHRASES.map((b) => b.id));
    const problems: string[] = [];
    for (const a of BANNED_ALLOW) {
      if (!SCANNED.includes(a.file)) problems.push(`${a.file} [${a.id}]: file is not scanned`);
      if (!ids.has(a.id)) problems.push(`${a.file} [${a.id}]: unknown phrase id`);
      if (!a.reason.trim()) problems.push(`${a.file} [${a.id}]: no reason`);
      if (!hits.some((h) => h.file === a.file && h.id === a.id)) problems.push(`${a.file} [${a.id}]: stale, matches nothing`);
    }
    expect(problems).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * "Instant confirmation" is gated, not banned (plan 07 §1.6)
 * ------------------------------------------------------------------------ */

/** Files that may say "Instant confirmation" about a listing; each decides with isInstantConfirmation(). */
const INSTANT_CONFIRMATION_FILES = [
  "src/lib/catalog/listing-facts.ts",
];
// Batch 4 (B4-2, preview P14): the cart rows lost their badges and the trip's
// mode is said once in the summary without the words, so the cart left this list.

/** Files that carry the words without deciding for a listing. */
const INSTANT_CONFIRMATION_EXEMPT: { file: string; reason: string }[] = [
  { file: "src/components/ui/badge.tsx", reason: "Defines InstantBadge; every file that renders it must be in INSTANT_CONFIRMATION_FILES." },
];
// Batch 2 wave 2A: the activity card (one badge from cardModel, never the
// instant label) and the filter panel (chip groups) no longer carry the words,
// so both left these lists. Adding the words back to either file fails the
// "every file that says it is listed" check below.

const INSTANT_RE = /instant confirmation|<InstantBadge\b/i;

describe("Instant confirmation is shown only through isInstantConfirmation", () => {
  const listed = new Set([...INSTANT_CONFIRMATION_FILES, ...INSTANT_CONFIRMATION_EXEMPT.map((e) => e.file)]);

  it("every file that says it is listed", () => {
    const unlisted: string[] = [];
    for (const [file, { flat, lineAt }] of code) {
      const m = INSTANT_RE.exec(flat);
      if (m && !listed.has(file)) unlisted.push(`${file}:${lineAt[m.index]} "${m[0]}"`);
    }
    expect(unlisted).toEqual([]);
  });

  it.each(INSTANT_CONFIRMATION_FILES)("%s calls isInstantConfirmation and still shows the label", (file) => {
    const { flat } = code.get(file) ?? flatten(stripComments(file, read(file)));
    expect(flat).toMatch(/\bisInstantConfirmation\(/);
    expect(flat).toMatch(INSTANT_RE);
  });

  it.each(INSTANT_CONFIRMATION_EXEMPT)("$file is exempt for a reason and still carries the words", ({ file, reason }) => {
    expect(reason.trim()).not.toBe("");
    expect(code.get(file)?.flat ?? "").toMatch(INSTANT_RE);
  });
});

/* ---------------------------------------------------------------------------
 * The mock agent roster stays mock (FR-8)
 * ------------------------------------------------------------------------ */

/** The only files that may import the mock roster from lib/inquiry. */
const AGENT_ROSTER_IMPORTERS = [
  "src/lib/api/index.ts", // mock inquiry API (assignAgent)
  "src/app/design-system/page.tsx",
  "src/lib/data/inquiries.ts", // development fixture; not edited (plan 07 §0 rule 2)
];

const INQUIRY_MODULE = join(root, "src/lib/inquiry");

function resolvesToInquiry(fromRel: string, spec: string): boolean {
  const target = spec.startsWith("@/") ? join(root, "src", spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(join(root, fromRel)), spec) : null;
  return target !== null && target.replace(/\.tsx?$/, "") === INQUIRY_MODULE;
}

function rosterImports(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  for (const stmt of sf.statements) {
    let spec: ts.Expression | undefined;
    let bindings: ts.NamedImportBindings | ts.NamedExportBindings | undefined;
    if (ts.isImportDeclaration(stmt)) {
      spec = stmt.moduleSpecifier;
      bindings = stmt.importClause?.namedBindings;
    } else if (ts.isExportDeclaration(stmt)) {
      spec = stmt.moduleSpecifier;
      bindings = stmt.exportClause;
    } else {
      continue;
    }
    if (!spec || !ts.isStringLiteral(spec) || !resolvesToInquiry(rel, spec.text)) continue;
    if (!bindings) {
      if (ts.isExportDeclaration(stmt)) found.push("export *");
      continue;
    }
    if (ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) {
      found.push("* (namespace)");
      continue;
    }
    for (const el of bindings.elements) {
      const name = (el.propertyName ?? el.name).text;
      if (name === "agents" || name === "assignAgent") found.push(name);
    }
  }
  return found;
}

describe("the mock agent roster", () => {
  it("is imported only by the mock API, /design-system and the fixture", () => {
    const offenders: string[] = [];
    for (const file of walk("src", (d) => d.endsWith("/__tests__"))) {
      if (AGENT_ROSTER_IMPORTERS.includes(file) || file === "src/lib/inquiry.ts") continue;
      const text = read(file);
      if (!text.includes("inquiry")) continue;
      const names = rosterImports(file, text);
      if (names.length) offenders.push(`${file}: ${names.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("the import check sees named, renamed and relative imports", () => {
    expect(rosterImports("src/app/x/page.tsx", 'import { agents, formatDeadline } from "@/lib/inquiry";')).toEqual(["agents"]);
    expect(rosterImports("src/lib/data/x.ts", 'import { assignAgent as pick } from "../inquiry";')).toEqual(["assignAgent"]);
    expect(rosterImports("src/app/x/page.tsx", 'import { formatDeadline } from "@/lib/inquiry";')).toEqual([]);
    expect(rosterImports("src/app/x/page.tsx", 'import { agents } from "@/lib/data/agents";')).toEqual([]);
  });
});
