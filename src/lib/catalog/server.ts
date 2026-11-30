import "server-only";
import { unstable_cache } from "next/cache";
import { after } from "next/server";
import { prisma } from "@/server/lib/db";
import { log } from "@/server/lib/logger";
import { AppError } from "@/server/lib/errors";
import { CATALOG_TAG } from "@/server/lib/catalog-cache";
import { activitySchema, toCategory } from "@/server/schemas/activity.schema";
import { activities as fixtureActivities } from "@/lib/data/activities";
import { categories as fixtureCategories } from "@/lib/data/categories";
import type { Activity, Category } from "@/lib/types";
import { READINESS_RULES_VERSION } from "@/server/services/readiness.service";
import { effectiveModeFrom, storefrontGate } from "./eligibility";
import { CATALOG_UNAVAILABLE_DIGEST } from "./unavailable";
import { catalogIsProduction } from "./production-env.mjs";

/**
 * Storefront read model for activities and categories.
 *
 * The database is the source of truth (admin console + imports write it);
 * the fixtures in `src/lib/data` are the seed and the fallback. One cached
 * snapshot (tag "catalog", 60s) feeds every server page, so a full render
 * costs one query, and `revalidateCatalog()` after any admin write makes the
 * storefront reflect it immediately.
 *
 * Fallback policy ("retry, then last good", owner decision 30 Nov 2026):
 *  - A transient connection failure (the pooler briefly out of reach) is
 *    retried twice, after 150 ms and 500 ms, only when the first attempt
 *    failed fast: the retries, their delays included, stay within 1.9 s
 *    of the start. A slow but healthy first read is never cut short: in
 *    production it gets 8 s (above Prisma's 5 s connect timeout), and when
 *    this instance holds a last good snapshot the visitor gets that after
 *    1.9 s while the read finishes in the background. A read that ends after
 *    its deadline still becomes the last good snapshot.
 *  - Production never serves the bundled fixtures. A failed read throws
 *    `CatalogUnavailableError`, so `unstable_cache` stores nothing and keeps
 *    its previous (stale) entry where it has one. When the cache has no
 *    entry to fall back on, `getCatalogSnapshot` serves the last real
 *    snapshot this server instance saw; with none, the error reaches the
 *    page and the visitor sees the short "try again" state (src/app/error.tsx).
 *    After a failed read the instance skips the database for 3 s (a
 *    cool-down, cleared by any success), and concurrent reads share one
 *    attempt, so an outage does not multiply the load on the pooler.
 *  - `next build` has no deadline and no cool-down: a slow read at build
 *    time waits, as before.
 *  - Outside production (local, CI, previews without a database) the fixtures
 *    are served as before, for a failed read and for a database that has
 *    never been seeded (zero product rows). In production an unseeded
 *    database counts as unavailable. A seeded catalogue with nothing
 *    published renders empty on purpose — an operator retiring every listing
 *    must see that reflected.
 *
 * Mode: every activity carries its EFFECTIVE mode (`product_eligibility`,
 * PRD-11), never the requested column and never the copy inside `content`.
 * Fixtures always sell as inquiry (PRD-13): a browse fallback can never open
 * a paid path. The release switch is applied again on every read, after the
 * cache, so switching it off turns every page to inquiry at once (CR-B2-8).
 */

export interface CatalogSnapshot {
  activities: Activity[];
  categories: Category[];
  generatedAt: string;
  source: "db" | "fixtures";
}

const TIER_ORDER: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, E: 4 };

function fixtureSnapshot(): CatalogSnapshot {
  const activities = fixtureActivities.map((a) => ({ ...a, fulfilmentMode: "inquiry" as const }));
  return { activities, categories: fixtureCategories, generatedAt: new Date().toISOString(), source: "fixtures" };
}

/** Backoff before each retry of a transient failure; two retries in all. */
export const CATALOG_RETRY_DELAYS_MS = [150, 500] as const;
/** Retries, their delays included, end within this of the start (owner: "retry twice in under 2 seconds"). */
export const CATALOG_READ_BUDGET_MS = 1_900;
/** A retry starts only if at least this much of the budget is left for it after its delay. */
export const CATALOG_MIN_ATTEMPT_MS = 200;
/** Production deadline of the first attempt: above Prisma's 5 s connect timeout, so its own P1001 is what gets logged. */
export const CATALOG_FIRST_ATTEMPT_MS = 8_000;
/** Outside production every attempt gets this, so one hung socket cannot hold the shared read for ever (review 123b R5). */
export const CATALOG_NON_PRODUCTION_ATTEMPT_MS = 30_000;
/** Production: with a last good snapshot in hand, a visitor waits at most this long for a slow read. */
export const CATALOG_LAST_GOOD_AFTER_MS = 1_900;
/**
 * After a failed read in production, this instance answers "unavailable" at
 * once for this long (review 123b R2: short, so "Try again" works within a
 * click or two once the pooler is back; any success clears it).
 */
export const CATALOG_COOL_DOWN_MS = 3_000;

/**
 * Prisma codes for "the database could not be reached right now": P1001 can't
 * reach the server, P1002 server timed out, P1008 operation timed out, P1017
 * server closed the connection. The production failure of 30 Nov 2026 was a
 * `PrismaClientKnownRequestError` with code P1001 ("Can't reach database
 * server at …pooler.supabase.com:6543"); on a first connect the same failure
 * comes as a `PrismaClientInitializationError` carrying `errorCode`.
 */
const TRANSIENT_DB_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);

/** An attempt that ran past its deadline. Never retried: the time is spent. */
export class CatalogReadDeadlineError extends Error {
  readonly code = "CATALOG_DEADLINE";
  constructor(ms: number) {
    super(`Catalogue read did not finish within ${ms} ms`);
    this.name = "CatalogReadDeadlineError";
  }
}

/**
 * Race one attempt against the time left in the budget. Prisma cannot cancel
 * a query, so an abandoned attempt keeps running until its own timeout; its
 * late result or failure is ignored (never an unhandled rejection).
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CatalogReadDeadlineError(ms)), Math.max(0, ms));
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** The Prisma error code of a failure, if it carries one (`code` on request errors, `errorCode` on initialization errors). */
export function dbErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const e = error as { code?: unknown; errorCode?: unknown };
  if (typeof e.code === "string") return e.code;
  if (typeof e.errorCode === "string") return e.errorCode;
  return undefined;
}

/** A connection-level failure that a short retry can cure. Query, validation and data errors are not. */
export function isTransientDbError(error: unknown): boolean {
  const code = dbErrorCode(error);
  if (code) return TRANSIENT_DB_CODES.has(code);
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  // An initialization error without a code is a failed connect.
  if (name === "PrismaClientInitializationError") return true;
  return typeof message === "string" && message.includes("Can't reach database server");
}

/**
 * The catalogue could not be read and there is nothing real to serve. A 503
 * through the API error envelope (`handle()` in src/server/lib/http.ts); on a
 * page, the fixed digest lets the route error boundary show the
 * "couldn't load activities" state (Next keeps a digest that is already set).
 */
export class CatalogUnavailableError extends AppError {
  readonly digest = CATALOG_UNAVAILABLE_DIGEST;
  constructor() {
    super({
      status: 503,
      code: "UNAVAILABLE",
      message: "We couldn't load activities right now",
      recovery: "Please try again in a moment. Or message us on WhatsApp.",
      retryable: true,
    });
    this.name = "CatalogUnavailableError";
  }
}

/** Production is the one place sample listings must never appear: APP_ENV, or VERCEL_ENV when APP_ENV is unset (src/lib/catalog/production-env.mjs). */
function isProduction(): boolean {
  return catalogIsProduction(process.env.APP_ENV, process.env.VERCEL_ENV);
}

/** `next build` (set by Next before its page-data and prerender workers start): no deadline, no cool-down. */
function isBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The last snapshot read from the database by this server instance (never
 * fixtures). Served only when the read fails and the cache has nothing to
 * fall back on; it is never written back into the shared cache, so an older
 * copy held here can never replace a newer one there.
 */
let lastGoodSnapshot: CatalogSnapshot | null = null;
/** Production only: until this time (ms since epoch) the database is not tried again after a failed read. */
let coolDownUntil = 0;
/** One read at a time per instance: concurrent callers share it. */
let inflightLoad: Promise<CatalogSnapshot> | null = null;

/** Test seam: forget the last good snapshot, the cool-down and any shared read. */
export function resetCatalogReadState(): void {
  lastGoodSnapshot = null;
  coolDownUntil = 0;
  inflightLoad = null;
}

function loadSnapshotShared(): Promise<CatalogSnapshot> {
  inflightLoad ??= loadSnapshot().finally(() => {
    inflightLoad = null;
  });
  return inflightLoad;
}

/**
 * Remember a real snapshot as the last good copy, but never step back to an
 * older one (review 123c N2): a served fallback or stale cache entry must not
 * replace a newer copy that a late read has just kept.
 */
function rememberIfNewer(snapshot: CatalogSnapshot): void {
  if (snapshot.source !== "db") return;
  if (lastGoodSnapshot && snapshot.generatedAt < lastGoodSnapshot.generatedAt) return;
  lastGoodSnapshot = snapshot;
}

/** A read that just reached the database: remember it, and end any cool-down (the database answered). */
function keepGood(snapshot: CatalogSnapshot): void {
  if (snapshot.source !== "db") return;
  rememberIfNewer(snapshot);
  coolDownUntil = 0;
}

/** Deadline of one attempt, or null for none (the build). */
function attemptLimit(attempt: number, started: number, production: boolean, building: boolean): number | null {
  if (building) return null;
  if (!production) return CATALOG_NON_PRODUCTION_ATTEMPT_MS;
  return attempt === 1 ? CATALOG_FIRST_ATTEMPT_MS : CATALOG_READ_BUDGET_MS - (Date.now() - started);
}

async function loadSnapshot(): Promise<CatalogSnapshot> {
  const production = isProduction();
  const building = isBuildPhase();
  if (production && !building && Date.now() < coolDownUntil) throw new CatalogUnavailableError();
  const started = Date.now();
  let attempt = 1;
  for (;;) {
    const attemptRead = readSnapshot(production);
    try {
      const limit = attemptLimit(attempt, started, production, building);
      const snapshot = await (limit === null ? attemptRead : withDeadline(attemptRead, limit));
      keepGood(snapshot);
      return snapshot;
    } catch (error) {
      if (error instanceof CatalogReadDeadlineError) {
        // The read is abandoned, not cancelled: if it still succeeds, keep it (review 123b R1).
        attemptRead.then((late) => {
          if (late.source !== "db") return;
          log.info("catalog.late_read_kept", { attempt });
          keepGood(late);
        }, () => {});
      }
      if (error instanceof CatalogUnavailableError) {
        // Production with an unseeded database: already logged, never retried.
        if (!building) coolDownUntil = Date.now() + CATALOG_COOL_DOWN_MS;
        throw error;
      }
      const delay = CATALOG_RETRY_DELAYS_MS[attempt - 1];
      if (delay !== undefined && isTransientDbError(error) && Date.now() - started + delay + CATALOG_MIN_ATTEMPT_MS <= CATALOG_READ_BUDGET_MS) {
        log.warn("catalog.load_retry", { attempt, errorCode: dbErrorCode(error) ?? "none" });
        await sleep(delay);
        attempt += 1;
        continue;
      }
      if (production) {
        // Never fixtures in production. Throwing keeps unstable_cache from
        // storing anything: its previous entry stays and is served stale.
        if (!building) coolDownUntil = Date.now() + CATALOG_COOL_DOWN_MS;
        log.error("catalog.load_failed — serving the previous catalogue, no fixtures", { attempts: attempt, errorCode: dbErrorCode(error) ?? "none", error });
        throw new CatalogUnavailableError();
      }
      log.error("catalog.load_failed — serving fixtures", { attempts: attempt, errorCode: dbErrorCode(error) ?? "none", error });
      return fixtureSnapshot();
    }
  }
}

async function readSnapshot(production: boolean): Promise<CatalogSnapshot> {
  const [products, cats] = await Promise.all([
    prisma.product.findMany({ where: { status: "published", deletedAt: null }, select: { id: true, content: true, slug: true, eligibility: { select: { effectiveMode: true, readinessVersion: true } }, listingLink: { select: { noindex: true, deactivatedAt: true, unavailableSince: true, hiddenAt: true } } } }),
    prisma.category.findMany({ where: { status: "published", deletedAt: null }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
  ]);
  const activities: Activity[] = [];
  const gate = storefrontGate();
  for (const p of products) {
    const parsed = activitySchema.safeParse(p.content);
    if (!parsed.success) {
      log.warn("catalog.invalid_content", { slug: p.slug });
      continue;
    }
    const noindex = Boolean(p.listingLink && !p.listingLink.deactivatedAt && p.listingLink.noindex);
    // Doc 30 N3 (D19): the TravelDesk tour is gone; the page says so until it is hidden or the tour returns.
    const unavailable = Boolean(p.listingLink && !p.listingLink.deactivatedAt && p.listingLink.unavailableSince && !p.listingLink.hiddenAt);
    activities.push({ ...(parsed.data as Activity), productId: p.id, fulfilmentMode: effectiveModeFrom(p.eligibility, gate), ...(noindex ? { noindex: true } : {}), ...(unavailable ? { currentlyUnavailable: true } : {}) });
  }
  // An empty catalogue is a real state (everything unpublished/retired), not a
  // failure: never resurrect the bundled fixtures here. Fixtures only serve
  // outside production, when the seed never ran or the database cannot be
  // reached (loadSnapshot above).
  if (activities.length === 0) {
    const anyProduct = await prisma.product.count();
    if (anyProduct === 0) {
      if (production) {
        // An empty or wrongly connected database in production: never sample listings.
        log.error("catalog.unseeded_db — production, treating the catalogue as unavailable");
        throw new CatalogUnavailableError();
      }
      log.warn("catalog.unseeded_db — serving fixtures");
      return fixtureSnapshot();
    }
  }
  // Fixture order: tier, then the original hand-curated order, then title.
  const fixtureIndex = new Map(fixtureActivities.map((a, i) => [a.slug, i]));
  activities.sort((a, b) => {
    const t = (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9);
    if (t !== 0) return t;
    const ia = fixtureIndex.get(a.slug) ?? 1e6;
    const ib = fixtureIndex.get(b.slug) ?? 1e6;
    if (ia !== ib) return ia - ib;
    return a.title.localeCompare(b.title);
  });
  // No published category rows: the bundled list outside production, none in production (the footer and 404 hide an empty list).
  const categories = cats.length ? cats.map(toCategory) : production ? [] : fixtureCategories;
  return { activities, categories, generatedAt: new Date().toISOString(), source: "db" };
}

const cachedSnapshot = unstable_cache(loadSnapshotShared, ["catalog-snapshot-v1", `readiness-${READINESS_RULES_VERSION}`], { tags: [CATALOG_TAG], revalidate: 60 });

/** A cached snapshot under the live release switch: off means every activity is inquiry, whatever was cached. */
export function gateSnapshot(snapshot: CatalogSnapshot, releaseEnabled: boolean): CatalogSnapshot {
  if (releaseEnabled || !snapshot.activities.some((a) => a.fulfilmentMode === "instant")) return snapshot;
  return { ...snapshot, activities: snapshot.activities.map((a) => (a.fulfilmentMode === "instant" ? { ...a, fulfilmentMode: "inquiry" as const } : a)) };
}

/**
 * The cached snapshot under the live release switch. When the read fails
 * with no cache entry behind it (production only; elsewhere the fixtures
 * answer), the last real snapshot this instance saw is served instead; with
 * none, `CatalogUnavailableError` reaches the caller.
 */
export async function getCatalogSnapshot(): Promise<CatalogSnapshot> {
  let snapshot: CatalogSnapshot;
  try {
    const read = cachedSnapshot();
    const fallback = lastGoodSnapshot;
    // Production, at run time, with a real copy in hand: a slow read does not keep the visitor waiting.
    snapshot = fallback && isProduction() && !isBuildPhase() ? await orLastGoodAfter(read, fallback) : await read;
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    if (!lastGoodSnapshot) {
      log.error("catalog.unavailable — no last good snapshot, showing the try-again page");
      throw error;
    }
    snapshot = servingLastGood(lastGoodSnapshot, "read_failed");
  }
  rememberIfNewer(snapshot);
  return gateSnapshot(snapshot, storefrontGate().releaseEnabled);
}

function servingLastGood(snapshot: CatalogSnapshot, reason: "read_failed" | "read_slow"): CatalogSnapshot {
  log.warn("catalog.serving_last_good", { reason, generatedAt: snapshot.generatedAt, ageMinutes: Math.round((Date.now() - Date.parse(snapshot.generatedAt)) / 60_000) });
  return snapshot;
}

/**
 * The read, or the last good snapshot once `CATALOG_LAST_GOOD_AFTER_MS` has
 * passed. The read carries on: a late success becomes the last good copy
 * (`keepGood` in loadSnapshot, and here for a cache hit), and a late failure
 * is ignored. A failure inside the window rejects as usual.
 *
 * The read left behind is handed to Next's `after()` so the platform keeps the
 * function alive until it settles (review 123c N1); otherwise a paused
 * instance would leave the shared read pending and its 8 s deadline would
 * fire on the next request as a false `CATALOG_DEADLINE`. `after()` throws
 * outside a request scope (scripts, tests); there the read simply carries on.
 */
async function orLastGoodAfter(read: Promise<CatalogSnapshot>, fallback: CatalogSnapshot): Promise<CatalogSnapshot> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<"slow">((resolve) => {
    timer = setTimeout(() => resolve("slow"), CATALOG_LAST_GOOD_AFTER_MS);
  });
  try {
    const first = await Promise.race([read, slow]);
    if (first !== "slow") return first;
    const settle = read.then(
      (late) => rememberIfNewer(late),
      () => {},
    );
    try {
      after(() => settle);
    } catch {
      // No request scope: nothing to keep alive.
    }
    return servingLastGood(fallback, "read_slow");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For page furniture around the catalogue (the footer, the 404 page): an
 * unavailable catalogue renders as nothing rather than taking the whole page
 * down with it. Any other error still throws.
 */
export async function orWhenCatalogUnavailable<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof CatalogUnavailableError) return fallback;
    throw error;
  }
}

export async function getActivities(): Promise<Activity[]> {
  return (await getCatalogSnapshot()).activities;
}

export async function getActivityBySlug(slug: string): Promise<Activity | null> {
  return (await getActivities()).find((a) => a.slug === slug) ?? null;
}

export async function getActivitiesBySlugs(slugs: string[]): Promise<Activity[]> {
  const list = await getActivities();
  return slugs.map((s) => list.find((a) => a.slug === s)).filter((a): a is Activity => Boolean(a));
}

export async function getCategories(): Promise<Category[]> {
  return (await getCatalogSnapshot()).categories;
}

export async function getCategoryBySlug(slug: string): Promise<Category | null> {
  return (await getCategories()).find((c) => c.slug === slug) ?? null;
}
