import "server-only";
import { unstable_cache } from "next/cache";
import { prisma } from "@/server/lib/db";
import { env } from "@/server/lib/env";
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
 *    retried twice, after 150 ms and 500 ms, and only while the whole read is
 *    inside a 2 s budget. Other errors are not retried.
 *  - Production never serves the bundled fixtures on a failed read. The read
 *    throws `CatalogUnavailableError`, so `unstable_cache` stores nothing and
 *    keeps its previous (stale) entry where it has one. When the cache has no
 *    entry to fall back on, `getCatalogSnapshot` serves the last real
 *    snapshot this server instance saw; with none, the error reaches the
 *    page and the visitor sees the short "try again" state (src/app/error.tsx).
 *  - Outside production (local, CI, previews without a database) the fixtures
 *    are served as before.
 *  - A database that has never been seeded (zero product rows) serves the
 *    fixtures in every environment. A seeded catalogue with nothing published
 *    renders empty on purpose — an operator retiring every listing must see
 *    that reflected.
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
/** A retry only starts while the whole read, its delay included, stays under this. */
export const CATALOG_RETRY_BUDGET_MS = 2_000;

/**
 * Prisma codes for "the database could not be reached right now": P1001 can't
 * reach the server, P1002 server timed out, P1008 operation timed out, P1017
 * server closed the connection. The production failure of 30 Nov 2026 was a
 * `PrismaClientKnownRequestError` with code P1001 ("Can't reach database
 * server at …pooler.supabase.com:6543"); on a first connect the same failure
 * comes as a `PrismaClientInitializationError` carrying `errorCode`.
 */
const TRANSIENT_DB_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);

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

/** Production is the one place sample listings must never appear. An unreadable environment counts as production when APP_ENV says so. */
function isProduction(): boolean {
  try {
    return env().isProduction;
  } catch {
    return process.env.APP_ENV === "production";
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The last snapshot read from the database by this server instance (never
 * fixtures). Served only when the read fails and the cache has nothing to
 * fall back on; it is never written back into the shared cache, so an older
 * copy held here can never replace a newer one there.
 */
let lastGoodSnapshot: CatalogSnapshot | null = null;

/** Test seam: forget the last good snapshot. */
export function resetLastGoodSnapshot(): void {
  lastGoodSnapshot = null;
}

async function loadSnapshot(): Promise<CatalogSnapshot> {
  const started = Date.now();
  let attempt = 1;
  for (;;) {
    try {
      return await readSnapshot();
    } catch (error) {
      const delay = CATALOG_RETRY_DELAYS_MS[attempt - 1];
      if (delay !== undefined && isTransientDbError(error) && Date.now() - started + delay < CATALOG_RETRY_BUDGET_MS) {
        log.warn("catalog.load_retry", { attempt, errorCode: dbErrorCode(error) ?? "none" });
        await sleep(delay);
        attempt += 1;
        continue;
      }
      if (isProduction()) {
        // Never fixtures in production. Throwing keeps unstable_cache from
        // storing anything: its previous entry stays and is served stale.
        log.error("catalog.load_failed — serving the previous catalogue, no fixtures", { attempts: attempt, errorCode: dbErrorCode(error) ?? "none", error });
        throw new CatalogUnavailableError();
      }
      log.error("catalog.load_failed — serving fixtures", { attempts: attempt, errorCode: dbErrorCode(error) ?? "none", error });
      return fixtureSnapshot();
    }
  }
}

async function readSnapshot(): Promise<CatalogSnapshot> {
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
  // when the seed never ran, or outside production when the database cannot
  // be reached (loadSnapshot above).
  if (activities.length === 0) {
    const anyProduct = await prisma.product.count();
    if (anyProduct === 0) {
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
  const categories = cats.length ? cats.map(toCategory) : fixtureCategories;
  return { activities, categories, generatedAt: new Date().toISOString(), source: "db" };
}

const cachedSnapshot = unstable_cache(loadSnapshot, ["catalog-snapshot-v1", `readiness-${READINESS_RULES_VERSION}`], { tags: [CATALOG_TAG], revalidate: 60 });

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
    snapshot = await cachedSnapshot();
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    if (!lastGoodSnapshot) {
      log.error("catalog.unavailable — no last good snapshot, showing the try-again page");
      throw error;
    }
    log.warn("catalog.serving_last_good", { generatedAt: lastGoodSnapshot.generatedAt });
    snapshot = lastGoodSnapshot;
  }
  if (snapshot.source === "db") lastGoodSnapshot = snapshot;
  return gateSnapshot(snapshot, storefrontGate().releaseEnabled);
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
