/**
 * Public bundle guard (doc 31 §2.17): the staff Desk must not make the website
 * heavier, and none of its code may be served to visitors.
 *
 * Reads a finished `next build` and, for every public page route (not /admin):
 *   1. adds up the gzip size of the JavaScript the route loads: the framework
 *      files (`rootMainFiles`) and the route's entry files (`entryJSFiles`: its
 *      layouts and its page);
 *   2. compares it with scripts/public-bundle-baseline.json and fails on growth
 *      above 2 KB or above 2%, whichever comes first;
 *   3. fails when a chunk a public route can load holds a staff marker string.
 *
 * Manifest names and shapes were read from a real Next 16.4.6 Turbopack build:
 *   .next/app-path-routes-manifest.json                      { "/cart/page": "/cart" }
 *   .next/build-manifest.json                                { rootMainFiles: [...] }
 *   .next/server/app/cart/page_client-reference-manifest.js  __RSC_MANIFEST["/cart/page"] = { entryJSFiles, clientModules }
 *   .next/server/app/cart/page/react-loadable-manifest.json  { id: { files: [...] } }
 * Any other shape fails: an empty result would prove nothing.
 *
 * Usage, after `next build` in the same job:
 *   node scripts/check-public-bundle.mjs
 *   node scripts/check-public-bundle.mjs --build <dir>            another build folder (default .next)
 *   node scripts/check-public-bundle.mjs --write [--build <dir>]  write the baseline from that build
 *
 * The baseline is the website before the Desk: commit 82b4b62, built on the CI
 * runner with the CI `build` job's environment, because sizes from another
 * machine or environment are not comparable. `accepted` in that file lists the
 * routes whose figure was raised since, with the reason. Write a new one only when a change to the
 * website itself is meant to cost weight, and say so in the pull request.
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

export const MAX_GROWTH_BYTES = 2 * 1024;
export const MAX_GROWTH_RATIO = 0.02;

/** Strings that exist only in staff Desk code. Permission and refusal codes survive minification; component names do not. */
export const STAFF_MARKERS = ["/admin/desk", "desk.commit", "desk.approve", "desk.costs.view", "staff_desk", "not_pilot_user"];

class GuardError extends Error {}
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    throw new GuardError(`${file} not found. Run this step AFTER \`next build\`, in the same job; if the build is there, the Next manifest layout may have changed.`);
  }
}

function readJson(file) {
  const text = readText(file);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new GuardError(`could not parse ${file}: ${err.message}`);
  }
}

/** The route's manifest object out of `globalThis.__RSC_MANIFEST["/x/page"] = {...};`. */
function readClientManifest(file, key) {
  const text = readText(file);
  const head = `__RSC_MANIFEST[${JSON.stringify(key)}]`;
  const at = text.indexOf(head);
  const open = at < 0 ? -1 : text.indexOf("{", at + head.length);
  let manifest = null;
  if (open >= 0) {
    try {
      manifest = JSON.parse(text.slice(open).trimEnd().replace(/;$/, ""));
    } catch {
      manifest = null;
    }
  }
  if (!isPlainObject(manifest) || !isPlainObject(manifest.entryJSFiles) || !Object.values(manifest.entryJSFiles).every(isStringList) || !isPlainObject(manifest.clientModules)) {
    throw new GuardError(`${file} does not have the expected shape (entryJSFiles and clientModules). The Next manifest format may have changed; update this guard before trusting it.`);
  }
  return manifest;
}

export function isPublicRoute(route) {
  return route !== "/admin" && !route.startsWith("/admin/") && route !== "/api" && !route.startsWith("/api/");
}

/** The files a route loads with their sizes: shows whether a page got new code, or the same code cut into other files. */
function filesOf(buildDir, route) {
  const key = Object.entries(readJson(path.join(buildDir, "app-path-routes-manifest.json"))).find(([k, r]) => r === route && k.endsWith("/page"))[0];
  const manifest = readClientManifest(path.join(buildDir, "server", "app", `${key}_client-reference-manifest.js`), key);
  const files = new Set(jsOnly([...readJson(path.join(buildDir, "build-manifest.json")).rootMainFiles, ...Object.values(manifest.entryJSFiles).flat()]));
  const sized = [...files].map((f) => ({ f, bytes: fs.readFileSync(path.join(buildDir, f)) })).map(({ f, bytes }) => ({ f, raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length }));
  const raw = sized.reduce((n, x) => n + x.raw, 0);
  return [`    ${route}: ${sized.length} files, ${raw} bytes before compression`, ...sized.sort((a, b) => b.raw - a.raw).map((x) => `      ${x.f}  ${x.raw} raw  ${x.gzip} gzip`)];
}

/** Chunk paths are written with and without the public prefix. */
const chunkPath = (f) => f.replace(/^\/?_next\//, "").replace(/^\//, "").replace(/\?.*$/, "");
const jsOnly = (files) => files.map(chunkPath).filter((f) => f.endsWith(".js"));

/**
 * Every public route of a build: gzip bytes loaded, and every chunk it can load.
 * @param {string} buildDir
 * @returns {Record<string, { gzipBytes: number, chunks: string[] }>}
 */
export function measureBuild(buildDir) {
  const routes = readJson(path.join(buildDir, "app-path-routes-manifest.json"));
  const build = readJson(path.join(buildDir, "build-manifest.json"));
  if (!isPlainObject(routes) || !Object.values(routes).every((r) => typeof r === "string")) throw new GuardError("app-path-routes-manifest.json does not have the expected shape.");
  if (!isPlainObject(build) || !isStringList(build.rootMainFiles) || build.rootMainFiles.length === 0) throw new GuardError("build-manifest.json lists no rootMainFiles.");

  const sizes = new Map();
  const gzipOf = (file) => {
    if (!sizes.has(file)) {
      const full = path.join(buildDir, file);
      if (!fs.existsSync(full)) throw new GuardError(`the manifests name ${file}, which is not in the build.`);
      sizes.set(file, gzipSync(fs.readFileSync(full), { level: 9 }).length);
    }
    return sizes.get(file);
  };

  const out = {};
  for (const [key, route] of Object.entries(routes).sort(([, a], [, b]) => a.localeCompare(b))) {
    if (!key.endsWith("/page") || !isPublicRoute(route)) continue;
    const manifest = readClientManifest(path.join(buildDir, "server", "app", `${key}_client-reference-manifest.js`), key);
    const loaded = new Set(jsOnly([...build.rootMainFiles, ...Object.values(manifest.entryJSFiles).flat()]));
    const reachable = new Set(loaded);
    for (const m of Object.values(manifest.clientModules)) for (const f of jsOnly(isStringList(m?.chunks) ? m.chunks : [])) reachable.add(f);
    // Parts loaded later with next/dynamic. A route without any has no such file.
    const lazy = path.join(buildDir, "server", "app", key, "react-loadable-manifest.json");
    if (fs.existsSync(lazy)) for (const m of Object.values(readJson(lazy))) for (const f of jsOnly(isStringList(m?.files) ? m.files : [])) reachable.add(f);
    out[route] = { gzipBytes: [...loaded].reduce((n, f) => n + gzipOf(f), 0), chunks: [...reachable].sort() };
  }
  // A home page always exists: without it the manifests were not read the way this guard expects.
  if (!out["/"]) throw new GuardError("the build lists no public home page. The Next manifest format may have changed.");
  return out;
}

/**
 * Every staff string in a chunk a public route can load.
 * @param {string} buildDir
 * @param {Record<string, { gzipBytes: number, chunks: string[] }>} measured
 * @returns {Array<{ chunk: string, marker: string, routes: string[] }>}
 */
export function findStaffMarkers(buildDir, measured) {
  const routesOf = new Map();
  for (const [route, m] of Object.entries(measured)) for (const c of m.chunks) routesOf.set(c, [...(routesOf.get(c) ?? []), route]);
  const found = [];
  for (const [chunk, routes] of routesOf) {
    const full = path.join(buildDir, chunk);
    if (!fs.existsSync(full)) throw new GuardError(`the manifests name ${chunk}, which is not in the build.`);
    const text = fs.readFileSync(full, "utf8");
    for (const marker of STAFF_MARKERS) if (text.includes(marker)) found.push({ chunk, marker, routes });
  }
  return found;
}

/**
 * Growth beyond either limit, and baseline routes the build no longer has. Routes new since the baseline are not judged.
 * @param {{ routes: Record<string, number> }} baseline
 * @param {Record<string, { gzipBytes: number, chunks: string[] }>} measured
 * @returns {{ grown: Array<{ route: string, before: number, now: number }>, missing: string[], added: string[] }}
 */
export function compareWithBaseline(baseline, measured) {
  const grown = [];
  const missing = [];
  for (const [route, before] of Object.entries(baseline.routes)) {
    const now = measured[route]?.gzipBytes;
    if (now === undefined) missing.push(route);
    else if (now - before > MAX_GROWTH_BYTES || now > before * (1 + MAX_GROWTH_RATIO)) grown.push({ route, before, now });
  }
  return { grown, missing, added: Object.keys(measured).filter((r) => !Object.hasOwn(baseline.routes, r)) };
}

function readBaseline(file) {
  if (!fs.existsSync(file)) {
    throw new GuardError(`no baseline at ${file}. Build commit 82b4b62 on the CI runner, then run this script with \`--write --build <that build>/.next\` and commit the file.`);
  }
  const baseline = readJson(file);
  const ok = isPlainObject(baseline) && isPlainObject(baseline.routes) && Object.keys(baseline.routes).length > 0 && Object.values(baseline.routes).every((n) => Number.isInteger(n) && n > 0);
  if (!ok) throw new GuardError(`${file} does not have the expected shape ({ routes: { "/": bytes } }).`);
  return baseline;
}

function main(argv) {
  const fail = (lines) => {
    console.error(`[check-public-bundle] FAIL: ${lines.join("\n")}`);
    return 1;
  };
  const buildAt = argv.indexOf("--build");
  const known = argv.every((a, i) => a === "--write" || a === "--build" || (buildAt >= 0 && i === buildAt + 1));
  if (!known || (buildAt >= 0 && !argv[buildAt + 1])) return fail(["usage: check-public-bundle.mjs [--write] [--build <dir>]"]);
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const buildDir = buildAt >= 0 ? path.resolve(argv[buildAt + 1]) : path.join(root, ".next");
  const baselineFile = path.join(root, "scripts", "public-bundle-baseline.json");
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

  try {
    const measured = measureBuild(buildDir);
    const markers = findStaffMarkers(buildDir, measured);
    if (markers.length) return fail(["staff Desk code is in chunks the website can load:", ...markers.map((m) => `  - "${m.marker}" in ${m.chunk} (${m.routes.slice(0, 5).join(", ")}${m.routes.length > 5 ? ` and ${m.routes.length - 5} more` : ""})`)]);

    if (argv.includes("--write")) {
      const routes = Object.fromEntries(Object.entries(measured).map(([r, m]) => [r, m.gzipBytes]));
      fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
      fs.writeFileSync(baselineFile, `${JSON.stringify({ unit: "gzip bytes of client JavaScript per public route", routes }, null, 2)}\n`);
      console.log(`[check-public-bundle] wrote ${Object.keys(routes).length} route(s) to ${baselineFile}`);
      return 0;
    }

    const { grown, missing, added } = compareWithBaseline(readBaseline(baselineFile), measured);
    if (missing.length) return fail([`the baseline has route(s) this build does not: ${missing.join(", ")}. If they were removed on purpose, write a new baseline.`]);
    if (grown.length) return fail([`public route(s) grew by more than ${kb(MAX_GROWTH_BYTES)} or ${MAX_GROWTH_RATIO * 100}%:`, ...grown.map((g) => `  - ${g.route}: ${kb(g.before)} to ${kb(g.now)}`), ...grown.flatMap((g) => filesOf(buildDir, g.route))]);
    console.log(`[check-public-bundle] OK: ${Object.keys(measured).length} public route(s) within the limits, no staff code.${added.length ? ` Not in the baseline: ${added.join(", ")}.` : ""}`);
    return 0;
  } catch (err) {
    if (err instanceof GuardError) return fail([err.message]);
    throw err;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
