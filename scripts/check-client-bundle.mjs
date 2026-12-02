/**
 * Client bundle check (quality batch E). Run AFTER `next build`, against the
 * `.next/` that build produced. Needs no secrets and no network.
 *
 * What it does:
 *   1. Prints the total size of the client JavaScript in `.next/static/chunks`
 *      (raw and gzip), and the ten largest chunks, so a change in what ships to
 *      the browser shows up in the CI log.
 *   2. Fails (exit 1) when a sentinel string from the deleted browser mock layer
 *      appears in any client chunk: the mocked fulfilment calls and their
 *      refusal error (src/lib/api), and the mock inquiries fixture
 *      (src/lib/data/inquiries.ts). Those modules are gone; a sentinel in a
 *      chunk means they, or a copy, came back into the storefront bundle.
 *   3. Reports, without failing, which chunks carry the fixture catalogue
 *      (src/lib/data/activities.ts). CI builds with APP_ENV=development, where
 *      the fixture catalogue is on and the /design-system page imports it, so
 *      its presence here says nothing about a production build. Whether a
 *      production build drops it is a separate measurement.
 *
 * Exit codes: 0 when no mock sentinel is found; 1 when one is, or when
 * `.next/static/chunks` is missing (run the build first).
 *
 * CI wiring: the `build` job in .github/workflows/ci.yml runs `next build` and
 * then this script in the same job.
 *
 * Run locally (after a build): node scripts/check-client-bundle.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const CHUNKS = path.join(process.cwd(), ".next", "static", "chunks");

/** Strings that only the deleted mock layer contained. Any of them in a client chunk fails the check. */
const MOCK_SENTINELS = [
  // MockUnavailableError: its name and message (src/lib/api/client.ts).
  // (Its message, "is not available online yet", is ordinary wording that real copy could use, so it is not a sentinel.)
  "MockUnavailableError",
  // The mocked price re-check (reverifyPrice, src/lib/api/index.ts).
  "The operator raised the rate for this date",
  // A mock inquiry reference only src/lib/data/inquiries.ts held.
  "INQ-198332",
];

/** A string only the fixture catalogue holds (a fixture supplier name). Reported, never fatal. */
const FIXTURE_SENTINEL = "Arabian Dunes Tourism LLC";

function listJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

if (!fs.existsSync(CHUNKS) || !fs.statSync(CHUNKS).isDirectory()) {
  console.error(`[check-client-bundle] ${path.relative(process.cwd(), CHUNKS)} not found: run \`next build\` first.`);
  process.exit(1);
}

const files = listJs(CHUNKS);
if (files.length === 0) {
  console.error("[check-client-bundle] no .js files under .next/static/chunks: the build output changed shape, so nothing could be checked.");
  process.exit(1);
}
let raw = 0;
let gzip = 0;
const sizes = [];
const mockHits = [];
const fixtureHits = [];

for (const file of files) {
  const buf = fs.readFileSync(file);
  const zipped = zlib.gzipSync(buf).byteLength;
  raw += buf.byteLength;
  gzip += zipped;
  const rel = path.relative(CHUNKS, file);
  sizes.push({ rel, raw: buf.byteLength, gzip: zipped });
  const text = buf.toString("utf8");
  for (const s of MOCK_SENTINELS) if (text.includes(s)) mockHits.push(`${rel}: "${s}"`);
  if (text.includes(FIXTURE_SENTINEL)) fixtureHits.push(rel);
}

console.log(`[check-client-bundle] ${files.length} client chunks in .next/static/chunks: ${kb(raw)} raw, ${kb(gzip)} gzip.`);
console.log("[check-client-bundle] largest chunks (raw / gzip):");
for (const s of sizes.sort((a, b) => b.raw - a.raw).slice(0, 10)) console.log(`  ${kb(s.raw).padStart(10)} ${kb(s.gzip).padStart(10)}  ${s.rel}`);

if (fixtureHits.length) {
  console.log(`[check-client-bundle] fixture catalogue present in ${fixtureHits.length} chunk(s) (informational; this build's APP_ENV decides whether fixtures are on):`);
  for (const rel of fixtureHits) console.log(`  ${rel}`);
} else {
  console.log("[check-client-bundle] fixture catalogue: not found in any client chunk.");
}

if (mockHits.length) {
  console.error("[check-client-bundle] FAIL: the deleted browser mock layer is back in the client bundle:");
  for (const hit of mockHits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log("[check-client-bundle] OK: no mock-layer sentinel in any client chunk.");
