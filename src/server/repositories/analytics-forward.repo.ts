import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import type { ForwardContext, ForwardEvent } from "../domain/analytics-forward";

/**
 * Delivery bookkeeping for the server forwarders (analytics plan batch O2,
 * item g). A row is claimed for one destination by flipping its
 * `forwarded_<destination>` flag from false to true in one conditional
 * UPDATE; only the caller whose UPDATE changed the row sends. The flag is
 * flipped back only when the request certainly did not deliver (a non-2xx
 * answer, or no connection was ever made), so the sweep can try again. So
 * `forwarded_ga4 = true` means "sent, or possibly sent", never "accepted":
 * the Measurement Protocol answers 2xx to malformed payloads too.
 *
 * The same UPDATE stamps `<destination>_attempted_at`. The sweep reads
 * never-tried rows first, then the longest-untried, so rows that keep
 * failing move to the back of the queue instead of blocking it.
 */

export type ForwardColumn = "forwardedGa4" | "forwardedPosthog";

const pick = (column: ForwardColumn, value: boolean): Pick<Prisma.AnalyticsEventWhereInput, ForwardColumn> =>
  column === "forwardedGa4" ? { forwardedGa4: value } : { forwardedPosthog: value };

const attempted = (column: ForwardColumn, at: Date): Prisma.AnalyticsEventUpdateManyMutationInput =>
  column === "forwardedGa4" ? { forwardedGa4: true, ga4AttemptedAt: at } : { forwardedPosthog: true, posthogAttemptedAt: at };

export const analyticsForwardRepo = {
  /**
   * Consent snapshot and join keys for an event: from its order when it has
   * one (an assisted order carries its inquiry's values), otherwise from its
   * inquiry. Null when neither row exists.
   */
  async context(event: Pick<ForwardEvent, "orderId" | "inquiryId">): Promise<ForwardContext | null> {
    if (event.orderId) {
      const o = await prisma.order.findUnique({
        where: { id: event.orderId },
        select: { analyticsConsent: true, gaClientId: true, gaSessionId: true, analyticsAid: true, _count: { select: { items: true } } },
      });
      if (!o) return null;
      return { analyticsConsent: o.analyticsConsent, gaClientId: o.gaClientId, gaSessionId: o.gaSessionId, analyticsAid: o.analyticsAid, itemCount: o._count.items };
    }
    if (event.inquiryId) {
      const i = await prisma.inquiry.findUnique({
        where: { id: event.inquiryId },
        select: { analyticsConsent: true, gaClientId: true, gaSessionId: true, analyticsAid: true },
      });
      if (!i) return null;
      return { ...i, itemCount: null };
    }
    return null;
  },

  /** True only for the one caller whose UPDATE flipped the flag. Stamps the attempt time. */
  async claim(eventId: string, column: ForwardColumn, at: Date = new Date()): Promise<boolean> {
    const r = await prisma.analyticsEvent.updateMany({
      where: { eventId, source: "server", ...pick(column, false) },
      data: attempted(column, at),
    });
    return r.count === 1;
  },

  async release(eventId: string, column: ForwardColumn): Promise<void> {
    await prisma.analyticsEvent.updateMany({
      where: { eventId, source: "server", ...pick(column, true) },
      data: pick(column, false) as Prisma.AnalyticsEventUpdateManyMutationInput,
    });
  },

  /**
   * Server rows of the given names not yet sent to the destination, recorded
   * since `since`: never-tried rows first (oldest first), then the rows whose
   * last attempt is longest ago, so a block of rows that keep failing cannot
   * hold the head of the queue. Only rows whose order (or, without an order,
   * inquiry) stored consent and the destination's join key, so rows that can
   * never be sent do not crowd out the ones that can.
   */
  async pending(column: ForwardColumn, names: readonly string[], since: Date, environment: string, limit: number): Promise<ForwardEvent[]> {
    if (!names.length) return [];
    const key: Prisma.OrderWhereInput & Prisma.InquiryWhereInput =
      column === "forwardedGa4" ? { analyticsConsent: true, gaClientId: { not: null } } : { analyticsConsent: true, analyticsAid: { not: null } };
    const rows = await prisma.analyticsEvent.findMany({
      where: {
        name: { in: [...names] },
        source: "server",
        environment,
        occurredAt: { gte: since },
        ...pick(column, false),
        OR: [
          { orderId: { not: null }, order: { is: key } },
          { orderId: null, inquiryId: { not: null }, inquiry: { is: key } },
        ],
      },
      orderBy: [
        column === "forwardedGa4" ? { ga4AttemptedAt: { sort: "asc", nulls: "first" } } : { posthogAttemptedAt: { sort: "asc", nulls: "first" } },
        { occurredAt: "asc" },
      ],
      take: limit,
      select: { name: true, eventId: true, source: true, environment: true, occurredAt: true, inquiryId: true, orderId: true, rail: true, valueMinor: true, currency: true },
    });
    return rows;
  },
};
