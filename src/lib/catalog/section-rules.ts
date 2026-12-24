import type { Activity, Faq, ItineraryStop } from "../types";
import { customerSafeFaqs } from "./listing-copy";

/**
 * Which product page sections print (frontend review 140, FR-31; build plan
 * 11 §1.4, package B3-0). A section with nothing to say is not printed: no
 * heading over an empty list, no "Pickup areas covered" over nothing, no
 * one-step timeline. Reads existing fields only.
 */

/** Lines with text, trimmed; blank and whitespace-only lines are dropped. */
export function contentLines(lines: readonly string[] | undefined): string[] {
  return (lines ?? []).map((l) => (typeof l === "string" ? l.trim() : "")).filter((l) => l.length > 0);
}

/** An itinerary prints only with at least two stops that each have a time and a title. */
export function itineraryStops(itinerary: readonly ItineraryStop[] | undefined): ItineraryStop[] {
  const stops = (itinerary ?? []).filter((s) => !!s && s.time?.trim() && s.title?.trim());
  return stops.length >= 2 ? stops : [];
}

export type MeetingSection =
  | { kind: "pickup"; meetingPoint: string | null; zones: string[] }
  | { kind: "meeting"; meetingPoint: string };

/**
 * The pickup or meeting point section: always for a listing with pickup
 * (where to wait, and "Check my hotel"), with the covered areas only when
 * some are listed; for a listing without pickup, only when a meeting point
 * is written.
 */
export function meetingSection(a: Pick<Activity, "pickupIncluded" | "meetingPoint" | "pickupZones">): MeetingSection | null {
  const point = a.meetingPoint?.trim() || null;
  if (a.pickupIncluded) return { kind: "pickup", meetingPoint: point, zones: contentLines(a.pickupZones) };
  return point ? { kind: "meeting", meetingPoint: point } : null;
}

export interface ProductSections {
  /** What's included and what isn't: either list has a line. */
  included: boolean;
  /** How the day runs: two or more timed stops. */
  itinerary: boolean;
  /** Pickup or meeting point. */
  meeting: boolean;
  /** Cancellation: always, every listing has a policy from its fields. */
  cancellation: true;
  /** Good to know (`importantInfo`). */
  goodToKnow: boolean;
  /** Food and dietary (`mealNote`). */
  food: boolean;
  /** FAQ, after supplier entries that send customers elsewhere are dropped. */
  faq: boolean;
}

export function productSections(
  a: Pick<Activity, "inclusions" | "exclusions" | "itinerary" | "pickupIncluded" | "meetingPoint" | "pickupZones" | "importantInfo" | "mealNote"> & {
    faqs?: readonly Faq[];
  },
): ProductSections {
  return {
    included: contentLines(a.inclusions).length > 0 || contentLines(a.exclusions).length > 0,
    itinerary: itineraryStops(a.itinerary).length > 0,
    meeting: meetingSection(a) !== null,
    cancellation: true,
    goodToKnow: contentLines(a.importantInfo).length > 0,
    food: !!a.mealNote?.trim(),
    faq: customerSafeFaqs([...(a.faqs ?? [])]).length > 0,
  };
}
