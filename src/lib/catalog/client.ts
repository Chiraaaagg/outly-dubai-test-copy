"use client";

import { useEffect, useState } from "react";
import { activities as fixtureActivities } from "@/lib/data/activities";
import { categories as fixtureCategories } from "@/lib/data/categories";
import type { Category } from "@/lib/types";
import type { PublicActivity } from "./public-activity";
import { toSlim, type SlimCatalog } from "./slim";

/**
 * Client-side catalogue for components that resolve slugs from localStorage
 * (cart, compare tray, saved list). Outside production it starts from the
 * bundled fixtures so the first paint is never empty, then swaps in the live
 * snapshot from `GET /api/catalog` once per page load (module-level cache).
 *
 * Production never shows the bundled sample listings (owner rule, record
 * 121): it starts empty, and a failed fetch leaves it empty with
 * `unavailable: true`, so pages can say the activities could not be loaded.
 */

/**
 * Whether the bundled fixtures may stand in for the live catalogue. Set at
 * build time in next.config.mjs from APP_ENV, or VERCEL_ENV when APP_ENV is
 * unset (src/lib/catalog/production-env.mjs; "off" in production), so the
 * server render and the browser agree.
 */
export function clientFixturesAllowed(): boolean {
  return process.env.NEXT_PUBLIC_CATALOG_FIXTURES !== "off";
}

export interface ClientCatalog {
  /**
   * `/api/catalog` strips the server-only `supplier` block (security audit
   * M3b), so the browser only ever has the public shape. The bundled fixtures
   * still carry it, but nothing on the client may rely on that.
   */
  activities: PublicActivity[];
  categories: Category[];
  live: boolean;
  /** True once the live fetch has finished, either way; until then the fixtures are only a first paint. */
  settled: boolean;
  /** Production only: the fetch failed and there is nothing to show (never the fixtures). */
  unavailable: boolean;
}

function fallback(settled: boolean): ClientCatalog {
  return clientFixturesAllowed()
    ? { activities: fixtureActivities, categories: fixtureCategories, live: false, settled, unavailable: false }
    : { activities: [], categories: [], live: false, settled, unavailable: settled };
}

let cache: ClientCatalog | null = null;
let inflight: Promise<ClientCatalog> | null = null;

async function fetchCatalog(): Promise<ClientCatalog> {
  if (cache) return cache;
  if (inflight) return inflight;
  inflight = fetch("/api/catalog", { credentials: "omit" })
    .then(async (r) => {
      if (!r.ok) throw new Error(`catalog ${r.status}`);
      const data = (await r.json()) as { activities?: PublicActivity[]; categories?: Category[] };
      const fixtures = clientFixturesAllowed();
      const live: ClientCatalog = {
        // A successful response is authoritative even when empty (everything retired).
        activities: Array.isArray(data.activities) ? data.activities : fixtures ? fixtureActivities : [],
        categories: data.categories?.length ? data.categories : fixtures ? fixtureCategories : [],
        live: true,
        settled: true,
        unavailable: false,
      };
      cache = live;
      return live;
    })
    .catch(() => fallback(true))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useCatalog(): ClientCatalog {
  const [state, setState] = useState<ClientCatalog>(() => cache ?? fallback(false));
  useEffect(() => {
    let alive = true;
    void fetchCatalog().then((c) => {
      if (alive) setState(c);
    });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

/* ------------------------------------------------------------ slim */

/** The slim stand-in: the fixtures outside production, nothing in production (header menu and search stay empty). */
function slimFallback(): SlimCatalog {
  return clientFixturesAllowed()
    ? { categories: fixtureCategories, activities: fixtureActivities.map(toSlim), generatedAt: "" }
    : { categories: [], activities: [], generatedAt: "" };
}
let slimCache: SlimCatalog | null = null;
let slimInflight: Promise<SlimCatalog> | null = null;

async function fetchSlim(): Promise<SlimCatalog> {
  if (slimCache) return slimCache;
  if (slimInflight) return slimInflight;
  slimInflight = fetch("/api/catalog/slim", { credentials: "omit" })
    .then(async (r) => {
      if (!r.ok) throw new Error(`catalog ${r.status}`);
      const data = (await r.json()) as Partial<SlimCatalog>;
      const standIn = slimFallback();
      const live: SlimCatalog = {
        categories: data.categories?.length ? data.categories : standIn.categories,
        activities: Array.isArray(data.activities) ? data.activities : standIn.activities,
        generatedAt: data.generatedAt ?? "",
      };
      slimCache = live;
      return live;
    })
    .catch(() => slimFallback())
    .finally(() => {
      slimInflight = null;
    });
  return slimInflight;
}

/**
 * Chrome-level catalogue (header menu, search suggestions, filter chips):
 * ~6 KB, browser-cached for a minute, fetched once per page load. Use
 * `useCatalog()` only where full documents are needed (cart, compare, saved).
 */
export function useSlimCatalog(): SlimCatalog {
  const [state, setState] = useState<SlimCatalog>(() => slimCache ?? slimFallback());
  useEffect(() => {
    let alive = true;
    void fetchSlim().then((c) => {
      if (alive) setState(c);
    });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

/** Test seam: the full and slim catalogues as one page load would fetch them, without React. */
export const loadClientCatalog = fetchCatalog;
export const loadSlimCatalog = fetchSlim;

/** Test seam: forget both module caches. */
export function resetClientCatalog(): void {
  cache = null;
  inflight = null;
  slimCache = null;
  slimInflight = null;
}

export function useActivityBySlug(slug: string | undefined): PublicActivity | undefined {
  const { activities } = useCatalog();
  return slug ? activities.find((a) => a.slug === slug) : undefined;
}
