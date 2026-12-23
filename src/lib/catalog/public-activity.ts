import type { Activity } from "@/lib/types";

/**
 * The activity as a Client Component may see it (security audit M3b).
 *
 * The `Activity` document carries a `supplier` block — `id`, `name`, `source`,
 * the 0–100 `reliability` score and `verifiedSince` — that exists for
 * ops/analytics only and is never rendered to visitors (types.ts §Supplier,
 * PRD §9.6: "Drives ranking, never shown publicly"). Serialising a full
 * `Activity` into a Client Component's props ships that block in the RSC
 * payload, where anyone can read it. The list endpoint (`/api/catalog`) was
 * already stripped in Batch 2 (commit e5f7b5c); this does the same for the
 * activity detail page, which hands the whole object to the booking widgets.
 *
 * `PublicActivity` is the full document minus `supplier`. Every field the
 * booking widgets and their helpers read is retained, so the page keeps its
 * behaviour; server-side code paths (metadata, JSON-LD, listing facts, search
 * ranking) keep using the full `Activity`.
 */
export type PublicActivity = Omit<Activity, "supplier">;

/**
 * Drop the server-only supplier block before the object crosses into a Client
 * Component. A pure projection: no field a client renders is touched.
 */
export function toPublicActivity(activity: Activity): PublicActivity {
  // Destructure the supplier block out; keep everything else as-is.
  const { supplier: _supplier, ...publicActivity } = activity;
  return publicActivity;
}
