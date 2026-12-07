/**
 * GA4 Measurement Protocol payload check (analytics plan section 8, batch O2).
 *
 * Builds synthetic `purchase`, `close_convert_lead` and `close_unconvert_lead`
 * payloads with the same builders the server forwarder uses
 * (src/server/domain/analytics-forward.ts) and posts them to GA4's
 * validation endpoint, `/debug/mp/collect`, which records nothing. Prints the
 * validation messages for each; a clean run prints none and exits 0.
 *
 * Owner-run only, never in CI, with the secret from the environment:
 *
 *   GA4_API_SECRET=... NEXT_PUBLIC_GA_MEASUREMENT_ID=G-... npx tsx scripts/ga4-mp-debug.ts
 *
 * Every id and amount is invented. The secret is never printed.
 */
import { randomUUID } from "node:crypto";
import { buildGa4Payload, type ForwardContext, type ForwardEvent } from "../src/server/domain/analytics-forward";

const measurementId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim();
const secret = process.env.GA4_API_SECRET?.trim();
if (!measurementId || !/^G-[A-Z0-9]{4,20}$/i.test(measurementId) || !secret) {
  console.error("Set NEXT_PUBLIC_GA_MEASUREMENT_ID (G-...) and GA4_API_SECRET in the environment.");
  process.exit(2);
}

const ctx: ForwardContext = { analyticsConsent: true, gaClientId: "555555555.1700000000", gaSessionId: "1700000000", analyticsAid: randomUUID(), itemCount: 1 };
const base: Omit<ForwardEvent, "name" | "eventId"> = {
  source: "server",
  environment: "production",
  occurredAt: new Date(),
  orderId: randomUUID(),
  inquiryId: randomUUID(),
  rail: "self_serve",
  valueMinor: 12_300n,
  currency: "AED",
};
const cases: ForwardEvent[] = [
  { ...base, name: "booking_confirmed", eventId: "debug-purchase-instant" },
  { ...base, name: "booking_confirmed", eventId: "debug-purchase-assisted", rail: "assisted", currency: "INR", valueMinor: 2_500_000n },
  { ...base, name: "inquiry_won", eventId: "debug-won", rail: "assisted", currency: "INR", valueMinor: 2_500_000n },
  { ...base, name: "inquiry_lost", eventId: "debug-lost", rail: "assisted", orderId: null },
];

const url = `https://www.google-analytics.com/debug/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(secret)}`;
let problems = 0;
for (const e of cases) {
  const payload = buildGa4Payload(e, ctx);
  if (!payload) {
    console.error(`${e.eventId}: the builder refused the synthetic event`);
    problems++;
    continue;
  }
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const body = (await res.json().catch(() => ({}))) as { validationMessages?: unknown[] };
  const messages = body.validationMessages ?? [];
  console.log(`${e.eventId} (${payload.events[0].name}): HTTP ${res.status}, ${messages.length} validation message(s)`);
  for (const m of messages) console.log(`  ${JSON.stringify(m)}`);
  if (!res.ok || messages.length) problems++;
}
process.exit(problems ? 1 : 0);
