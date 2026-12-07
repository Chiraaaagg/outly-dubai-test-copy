/**
 * OUTLYY taxonomy to GA4 events (analytics plan, section 2.2).
 *
 * `track()` keeps its own event names and properties; this module decides
 * what, if anything, GA4 receives for each one. It builds every GA4 payload
 * from an explicit field list, so a property is only sent when it is named
 * here. Free text, references, exact travel dates and contact details never
 * leave the browser through this path (plan section 2.1, rule 3).
 *
 * Pure and free of browser globals so it can be unit-tested.
 */

import type { AnalyticsEvent, EventProps } from "./analytics";
import { isServerOnlyEvent } from "./event-sources";

export type Ga4Value = string | number | boolean;

export interface Ga4Item {
  item_id: string;
  item_category?: string;
  item_variant?: string;
  price?: number;
  quantity?: number;
  index?: number;
}

export interface Ga4Event {
  name: string;
  params: Record<string, Ga4Value | Ga4Item[]>;
}

export interface Ga4MapContext {
  /** `location.pathname` of the page the event fired on. */
  pagePath: string;
}

/** GA4 caps parameter values at 100 characters. */
const MAX_STRING = 100;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** Error codes and other machine values: no spaces, short. Anything else is treated as free text. */
const CODE_LIKE = /^[A-Za-z0-9_.:-]{1,60}$/;
/**
 * Error codes: snake_case words (`card_declined`, `PAYMENT_DECLINED`), no hyphens and no long digit runs, so a
 * thrown message that is a reference (`OUT-12345674`) never passes.
 */
const ERROR_CODE = /^[A-Za-z][A-Za-z0-9_]{1,59}$/;
/** Six or more digits in a row: a phone number, a reference or a card fragment typed into a free field. */
const LONG_DIGITS = /\d{6,}/;

function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t || EMAIL_LIKE.test(t)) return undefined;
  return t.slice(0, MAX_STRING);
}

/** What a visitor typed (search box): `str` plus no long digit runs. */
function typed(v: unknown): string | undefined {
  const t = str(v);
  return t && !LONG_DIGITS.test(t) ? t : undefined;
}

function errorCode(v: unknown): string | undefined {
  return typeof v === "string" && ERROR_CODE.test(v) && !LONG_DIGITS.test(v) ? v : undefined;
}

function code(v: unknown): string | undefined {
  return typeof v === "string" && CODE_LIKE.test(v) ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function currency(v: unknown): string | undefined {
  return typeof v === "string" && /^[A-Z]{3}$/.test(v) ? v : undefined;
}

/** Drops undefined values so the payload only carries what is known. */
function compact(params: Record<string, Ga4Value | Ga4Item[] | undefined>): Record<string, Ga4Value | Ga4Item[]> {
  const out: Record<string, Ga4Value | Ga4Item[]> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined) out[k] = v;
  return out;
}

function itemFrom(props: EventProps, extra: Partial<Ga4Item> = {}): Ga4Item[] | undefined {
  const id = str(props.activity_slug) ?? str(props.activity_id) ?? str(props.combo_slug);
  if (!id) return undefined;
  const item: Ga4Item = { item_id: id };
  const category = str(props.activity_category);
  if (category) item.item_category = category;
  const variant = str(props.tier);
  if (variant) item.item_variant = variant;
  const price = num(props.price);
  if (price !== undefined) item.price = price;
  Object.assign(item, extra);
  return [item];
}

/** Value and currency travel together or not at all: GA4 rejects a value without a currency. */
function money(props: EventProps): { value?: number; currency?: string } {
  const value = num(props.value) ?? num(props.price);
  const ccy = currency(props.currency);
  return value !== undefined && ccy ? { value, currency: ccy } : {};
}

/**
 * Parameters allowed on events that have no dedicated mapping and are sent
 * under their own name. Everything else in `props` is dropped.
 */
function genericParams(props: EventProps): Record<string, Ga4Value | Ga4Item[] | undefined> {
  return {
    page_type: str(props.page_type),
    item_id: str(props.activity_slug),
    item_category: str(props.activity_category),
    tier: str(props.tier),
    rail: str(props.rail),
    fulfilment_mode: str(props.fulfilment_mode),
    result_count: num(props.result_count),
    position: num(props.position),
    item_count: num(props.item_count),
    guest_count: num(props.guest_count),
    field: code(props.field),
    error_code: errorCode(props.failure_reason),
    payment_type: code(props.payment_method),
    inquiry_source: code(props.inquiry_source),
    ...money(props),
  };
}

/** Browser events that GA4 already receives from the tag itself, or that are not worth a GA4 hit. */
const NOT_SENT: ReadonlySet<string> = new Set(["page_view", "landing_page_view"]);

/**
 * The GA4 event for one `track()` call, or `null` when GA4 should not get one.
 * Server-only names are never sent from the browser: the server forwards
 * outcomes itself (plan section 2.1, rule 2).
 */
export function toGa4Event(name: AnalyticsEvent, props: EventProps, ctx: Ga4MapContext): Ga4Event | null {
  if (NOT_SENT.has(name) || isServerOnlyEvent(name)) return null;

  switch (name) {
    case "activity_viewed":
      return { name: "view_item", params: compact({ items: itemFrom(props), ...money(props), page_type: str(props.page_type) }) };

    // Fired when a visitor opens a card (activity-card.tsx `onOpen`), so it is a selection, not an impression.
    case "activity_card_viewed":
      return {
        name: "select_item",
        params: compact({
          item_list_name: str(props.traffic_source) ?? str(props.page_type),
          items: itemFrom(props, num(props.position) !== undefined ? { index: num(props.position) } : {}),
        }),
      };

    case "search_submitted":
      return { name: "search", params: compact({ search_term: typed(props.filters), result_count: num(props.result_count), page_type: str(props.page_type) }) };

    case "search_suggestion_selected":
      return { name: "search_suggestion_selected", params: compact({ search_term: typed(props.filters), position: num(props.position) }) };

    case "filter_applied":
      return { name: "filter_applied", params: compact({ filter_label: str(props.filters), page_type: str(props.page_type) }) };

    case "sort_applied":
      return { name: "sort_applied", params: compact({ sort_key: code(props.sort) }) };

    case "activity_saved":
      return { name: "add_to_wishlist", params: compact({ items: itemFrom(props) }) };

    case "add_to_cart":
      return { name: "add_to_cart", params: compact({ items: itemFrom(props, { quantity: 1 }), ...money(props), guest_count: num(props.guest_count) }) };

    // `checkout_started` is also fired by the booking widget when a line is added to the trip; that case is
    // already counted as `add_to_cart`. Only the checkout page itself is a GA4 `begin_checkout`.
    case "checkout_started":
      if (ctx.pagePath !== "/checkout") return null;
      return { name: "begin_checkout", params: compact({ ...money(props), item_count: num(props.result_count) ?? num(props.item_count) }) };

    case "payment_initiated":
      return { name: "add_payment_info", params: compact({ payment_type: code(props.payment_method), ...money(props) }) };

    case "payment_failed":
      return { name: "payment_failed", params: compact({ payment_type: code(props.payment_method), error_code: errorCode(props.failure_reason) }) };

    case "inquiry_submitted":
      return {
        name: "generate_lead",
        params: compact({ lead_source: "inquiry", ...money(props), item_count: num(props.item_count), inquiry_source: code(props.inquiry_source) }),
      };

    case "whatsapp_initiated":
      return {
        name: "whatsapp_initiated",
        params: compact({ cta_location: str(props.page_type), whatsapp_context: code(props.whatsapp_context), item_id: str(props.activity_slug) }),
      };

    case "login":
    case "sign_up":
      return { name, params: compact({ method: code(props.method) }) };

    default:
      return { name, params: compact(genericParams(props)) };
  }
}
