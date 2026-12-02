import { NextResponse } from "next/server";
import { getCatalogSnapshot } from "@/lib/catalog/server";
import type { Activity } from "@/lib/types";
import { handle } from "@/server/lib/http";
import { RATE, publicRateLimit } from "@/server/lib/guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/catalog — public snapshot of published activities + categories.
 * Content only (supplier contacts and margins never live in the document).
 *
 * The `supplier` block (`id`, `name`, `source`, `reliability`,
 * `verifiedSince` — src/lib/types.ts) is internal/competitive data: the
 * reliability score drives ranking and `source`/`verifiedSince` are ops-only,
 * and the storefront renders none of it (the operator-verification badges were
 * removed, frontend review 140 FR-10). It is stripped from the public response
 * here, at the HTTP boundary, rather than in the read model, because
 * server-side ranking (`recommendedScore` in src/lib/search.ts) still reads
 * `supplier.reliability` from the in-process snapshot. CDN-cacheable for a
 * minute; admin writes revalidate the tag behind it.
 */
function toPublicActivity(a: Activity): Omit<Activity, "supplier"> {
  const copy: Omit<Activity, "supplier"> & { supplier?: Activity["supplier"] } = { ...a };
  delete copy.supplier;
  return copy;
}

export const GET = handle(async (req) => {
  await publicRateLimit(req, "catalog", RATE.publicRead);
  const snapshot = await getCatalogSnapshot();
  const activities = snapshot.activities.map(toPublicActivity);
  return NextResponse.json(
    { ...snapshot, activities },
    { headers: { "cache-control": "public, max-age=60, s-maxage=60, stale-while-revalidate=300" } },
  );
});
