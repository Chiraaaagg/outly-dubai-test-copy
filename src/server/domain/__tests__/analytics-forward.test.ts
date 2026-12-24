import { describe, expect, it } from "vitest";
import {
  buildGa4Payload,
  buildPosthogPayload,
  cleanAid,
  cleanGaClientId,
  cleanGaSessionId,
  FORWARD_EVENTS,
  FORWARD_MAX_AGE_MS,
  GA4_PARAM_FIELDS,
  GA4_SERVER_EVENT,
  POSTHOG_PROPERTY_FIELDS,
  skipReason,
  type ForwardContext,
  type ForwardEvent,
} from "../analytics-forward";

/**
 * Server forwarding rules (analytics plan batch O2, items d and e): which
 * rows may leave, and exactly which fields their payloads carry. Synthetic
 * ids only.
 */

const ORDER_ID = "0190a000-0000-7000-8000-0000000000d1";
const INQUIRY_ID = "0190a000-0000-7000-8000-0000000000e1";
const AID = "0190a000-0000-7000-8000-0000000000aa";
const PH_UUID = "0190a000-0000-5000-8000-0000000000f1";
const AT = new Date("2026-12-08T10:00:00.000Z");
const VERIFIED = ["payment_authorized", "payment_captured", "supplier_confirmed", "ticket_ready", "order_partially_fulfilled"];

const consented: ForwardContext = { analyticsConsent: true, gaClientId: "1234567890.1700000000", gaSessionId: "1700000123", analyticsAid: AID, itemCount: 2 };

function ev(over: Partial<ForwardEvent> = {}): ForwardEvent {
  return {
    name: "booking_confirmed",
    eventId: `booking_confirmed:${ORDER_ID}`,
    source: "server",
    environment: "production",
    occurredAt: AT,
    orderId: ORDER_ID,
    inquiryId: null,
    rail: "self_serve",
    valueMinor: 123450n,
    currency: "AED",
    ...over,
  };
}

describe("allow-lists", () => {
  it("each forwarder has its own list: GA4 three outcomes, PostHog the purchase, Meta nothing", () => {
    expect([...FORWARD_EVENTS.ga4].sort()).toEqual(["booking_confirmed", "inquiry_lost", "inquiry_won"]);
    expect([...FORWARD_EVENTS.posthog]).toEqual(["booking_confirmed"]);
    expect([...FORWARD_EVENTS.meta_capi]).toEqual([]);
  });

  it("the five verified money events and the browser funnel are on no list", () => {
    for (const list of Object.values(FORWARD_EVENTS)) {
      for (const name of [...VERIFIED, "inquiry_submitted", "page_view", "add_to_cart", "whatsapp_initiated"]) expect(list.has(name), name).toBe(false);
    }
  });

  it("GA4 names follow the plan's mapping", () => {
    expect(GA4_SERVER_EVENT).toEqual({ booking_confirmed: "purchase", inquiry_won: "close_convert_lead", inquiry_lost: "close_unconvert_lead" });
  });

  it("the retry window is 71 hours, an hour inside GA4's 72-hour Measurement Protocol limit", () => {
    expect(FORWARD_MAX_AGE_MS).toBe(71 * 3600 * 1000);
  });
});

describe("skipReason", () => {
  it("sends only server rows in production that are on the list, with consent and the join key", () => {
    expect(skipReason("ga4", ev(), consented)).toBeNull();
    expect(skipReason("posthog", ev(), consented)).toBeNull();
    expect(skipReason("ga4", ev({ environment: "staging" }), consented)).toBe("not_production");
    expect(skipReason("ga4", ev({ source: "client" }), consented)).toBe("not_server");
    expect(skipReason("posthog", ev({ name: "inquiry_won" }), consented)).toBe("not_listed");
    expect(skipReason("ga4", ev({ name: "payment_captured" }), consented)).toBe("not_listed");
    expect(skipReason("meta_capi", ev(), consented)).toBe("not_listed");
  });

  it("refuses without a consent snapshot of true", () => {
    expect(skipReason("ga4", ev(), null)).toBe("no_consent");
    expect(skipReason("ga4", ev(), { ...consented, analyticsConsent: false })).toBe("no_consent");
    expect(skipReason("posthog", ev(), { ...consented, analyticsConsent: null })).toBe("no_consent");
  });

  it("refuses without the destination's join key", () => {
    expect(skipReason("ga4", ev(), { ...consented, gaClientId: null })).toBe("no_join_key");
    expect(skipReason("ga4", ev(), { ...consented, gaClientId: "GA1.1.123.456" })).toBe("no_join_key");
    expect(skipReason("posthog", ev(), { ...consented, analyticsAid: null })).toBe("no_join_key");
    // Each destination needs only its own key.
    expect(skipReason("ga4", ev(), { ...consented, analyticsAid: null })).toBeNull();
    expect(skipReason("posthog", ev(), { ...consented, gaClientId: null })).toBeNull();
  });
});

describe("a staff Desk sale", () => {
  it("is on no list and gets no payload, with consent and every join key present", () => {
    const sale = ev({ name: "desk_sale_paid", eventId: `desk_sale_paid:${ORDER_ID}`, rail: "assisted" });
    for (const [name, list] of Object.entries(FORWARD_EVENTS)) {
      expect(list.has("desk_sale_paid"), name).toBe(false);
      expect(skipReason(name as keyof typeof FORWARD_EVENTS, sale, consented), name).toBe("not_listed");
    }
    expect(buildGa4Payload(sale, consented)).toBeNull();
    expect(buildPosthogPayload(sale, consented, "phc_test", PH_UUID)).toBeNull();
  });
});

describe("id shapes", () => {
  it("accepts GA ids and the first-party aid only in their own shapes", () => {
    expect(cleanGaClientId(" 1234567890.1700000000 ")).toBe("1234567890.1700000000");
    expect(cleanGaClientId("abc.def")).toBeNull();
    expect(cleanGaClientId("someone@example.test")).toBeNull();
    expect(cleanGaSessionId("1700000123")).toBe("1700000123");
    expect(cleanGaSessionId("17x")).toBeNull();
    expect(cleanAid(AID)).toBe(AID);
    expect(cleanAid("short")).toBeNull();
    expect(cleanAid("has spaces in it")).toBeNull();
    expect(cleanAid(42)).toBeNull();
  });
});

describe("GA4 Measurement Protocol payloads", () => {
  it("instant purchase: order id as transaction_id, value, currency, item count, rail, session id", () => {
    expect(buildGa4Payload(ev(), consented)).toEqual({
      client_id: "1234567890.1700000000",
      timestamp_micros: AT.getTime() * 1000,
      non_personalized_ads: true,
      consent: { ad_user_data: "DENIED", ad_personalization: "DENIED" },
      events: [
        {
          name: "purchase",
          params: {
            transaction_id: ORDER_ID,
            value: 1234.5,
            currency: "AED",
            item_count: 2,
            booking_rail: "self_serve",
            event_source: "server",
            session_id: "1700000123",
            engagement_time_msec: 1,
          },
        },
      ],
    });
  });

  it("assisted purchase: client_id and timestamp only, no session_id (the visit is long over)", () => {
    const p = buildGa4Payload(ev({ rail: "assisted", currency: "INR", valueMinor: 5000000n, inquiryId: INQUIRY_ID }), consented)!;
    expect(p.events[0].params).toEqual({ transaction_id: ORDER_ID, value: 50000, currency: "INR", item_count: 2, booking_rail: "assisted", event_source: "server" });
    expect(p.client_id).toBe("1234567890.1700000000");
  });

  it("instant purchase without a stored session id: no session_id and no engagement time", () => {
    const p = buildGa4Payload(ev(), { ...consented, gaSessionId: null })!;
    expect(p.events[0].params).not.toHaveProperty("session_id");
    expect(p.events[0].params).not.toHaveProperty("engagement_time_msec");
  });

  it("lead outcomes: close_convert_lead with value and currency, close_unconvert_lead with nothing personal", () => {
    const won = buildGa4Payload(ev({ name: "inquiry_won", eventId: "inquiry_won-x", rail: "assisted", currency: "INR", valueMinor: 250000n, inquiryId: INQUIRY_ID }), consented)!;
    expect(won.events).toEqual([{ name: "close_convert_lead", params: { value: 2500, currency: "INR", event_source: "server" } }]);
    const lost = buildGa4Payload(ev({ name: "inquiry_lost", eventId: "inquiry_lost-x", orderId: null, inquiryId: INQUIRY_ID, rail: "assisted", currency: "INR", valueMinor: 99900n }), consented)!;
    expect(lost.events).toEqual([{ name: "close_unconvert_lead", params: { event_source: "server" } }]);
  });

  it("value and currency travel together or not at all", () => {
    expect(buildGa4Payload(ev({ currency: "aed" }), consented)!.events[0].params).not.toHaveProperty("value");
    expect(buildGa4Payload(ev({ valueMinor: null }), consented)!.events[0].params).not.toHaveProperty("currency");
  });

  it("a purchase without a valid order id is not sent", () => {
    expect(buildGa4Payload(ev({ orderId: null }), consented)).toBeNull();
    expect(buildGa4Payload(ev({ orderId: "OUT-482913" }), consented)).toBeNull();
  });

  it("every param is on the event's field list", () => {
    for (const [e, ctx] of [
      [ev(), consented],
      [ev({ rail: "assisted" }), consented],
      [ev({ name: "inquiry_won" }), consented],
      [ev({ name: "inquiry_lost" }), consented],
    ] as const) {
      const p = buildGa4Payload(e, ctx)!;
      expect(Object.keys(p).sort()).toEqual(["client_id", "consent", "events", "non_personalized_ads", "timestamp_micros"]);
      for (const k of Object.keys(p.events[0].params)) expect(GA4_PARAM_FIELDS[p.events[0].name]).toContain(k);
    }
  });

  it("nothing for rows that must not be sent", () => {
    expect(buildGa4Payload(ev({ source: "client" }), consented)).toBeNull();
    expect(buildGa4Payload(ev({ environment: "development" }), consented)).toBeNull();
    expect(buildGa4Payload(ev(), { ...consented, analyticsConsent: false })).toBeNull();
    expect(buildGa4Payload(ev({ name: "payment_captured" }), consented)).toBeNull();
  });
});

describe("PostHog capture payloads", () => {
  it("booking_confirmed with the aid as distinct_id and property, no person profile", () => {
    expect(buildPosthogPayload(ev(), consented, "unit-posthog-key", PH_UUID)).toEqual({
      api_key: "unit-posthog-key",
      uuid: PH_UUID,
      event: "booking_confirmed",
      distinct_id: AID,
      timestamp: AT.toISOString(),
      properties: {
        aid: AID,
        order_id: ORDER_ID,
        value: 1234.5,
        currency: "AED",
        item_count: 2,
        booking_rail: "self_serve",
        event_source: "server",
        $lib: "outlyy-server",
        $process_person_profile: false,
      },
    });
  });

  it("every property is on the field list; nothing without a key, consent or aid", () => {
    const p = buildPosthogPayload(ev(), consented, "unit-posthog-key", PH_UUID)!;
    for (const k of Object.keys(p.properties)) expect(POSTHOG_PROPERTY_FIELDS).toContain(k);
    expect(buildPosthogPayload(ev(), consented, "", PH_UUID)).toBeNull();
    expect(buildPosthogPayload(ev(), { ...consented, analyticsConsent: false }, "unit-posthog-key", PH_UUID)).toBeNull();
    expect(buildPosthogPayload(ev(), { ...consented, analyticsAid: null }, "unit-posthog-key", PH_UUID)).toBeNull();
    expect(buildPosthogPayload(ev({ name: "inquiry_won" }), consented, "unit-posthog-key", PH_UUID)).toBeNull();
    expect(buildPosthogPayload(ev(), consented, "unit-posthog-key", "not-a-uuid")).toBeNull();
  });
});

describe("no references, agent ids, contact details or net rates", () => {
  // A row as the service writes it, with everything the old props carried. The builders take only named fields.
  const leaky = {
    ...ev({ rail: "assisted", inquiryId: INQUIRY_ID }),
    props: {
      order_reference: "OUT-482913",
      inquiry_reference: "INQ-104821",
      agent_id: "0190a000-0000-7000-8000-0000000000ab",
      lead_name: "Synthetic Person",
      lead_email: "person@example.test",
      lead_phone: "+15555550123",
      net_cost_aed: 77700,
      special_requests: "free text",
    },
    netCostAed: 77700n,
    productSlug: "zz-synthetic-activity",
  } as unknown as ForwardEvent;

  it("none of them reach either payload", () => {
    const bodies = [JSON.stringify(buildGa4Payload(leaky, consented)), JSON.stringify(buildPosthogPayload(leaky, consented, "unit-posthog-key", PH_UUID))];
    for (const body of bodies) {
      expect(body).not.toBe("null");
      for (const needle of ["OUT-482913", "INQ-104821", "0190a000-0000-7000-8000-0000000000ab", "Synthetic Person", "person@example.test", "+15555550123", "77700", "free text", "zz-synthetic-activity", "reference", "agent", "net_cost"]) {
        expect(body, needle).not.toContain(needle);
      }
    }
  });
});
