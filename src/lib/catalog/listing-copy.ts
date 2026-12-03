import { PRICE_NOTE } from "../claims";
import { priceInDisplay } from "../currency";
import { siteConfig } from "../site-config";
import type { Activity, Faq, FulfilmentMode } from "../types";
import { cancellationPolicyBeforeQuote, formatDuration } from "../utils";
import { priceDisplayFor } from "./price-display";

/**
 * Product-page copy built from the page's own fields (frontend review 140,
 * FR-11, FR-12, FR-13; build plan 07 §1.5).
 *
 * Supplier SEO fields (`a.seo.*`) are never read: they carried ratings,
 * review counts, another company's name and prices that did not match the
 * page (FR-11, B-2).
 */

/**
 * Title is the listing title (the root layout adds "| OUTLYY"). Description:
 * duration when known, pickup or "Meet at the venue", the cancellation
 * sentence, and the price sentence in AED. `mode` is the mode the page
 * renders (it can differ from the stored `fulfilmentMode`).
 */
export function listingMetadata(a: Activity, opts: { mode: FulfilmentMode }): { title: string; description: string } {
  const parts: string[] = [];
  if (a.durationMinutes > 0) parts.push(`About ${formatDuration(a.durationMinutes)}.`);
  parts.push(a.pickupIncluded ? "Hotel pickup included." : "Meet at the venue.");
  parts.push(cancellationSummary(a, opts.mode).sentence);
  parts.push(priceSentence(a, opts.mode));
  return { title: a.title, description: parts.join(" ") };
}

function priceSentence(a: Activity, mode: FulfilmentMode): string {
  const d = priceDisplayFor({ ...a, fulfilmentMode: mode }, { surface: "page" });
  if (d.kind === "on_request") return "Price on request.";
  const amount = `${d.prefix === "from" ? "From " : ""}${priceInDisplay(d.amount, "AED")} ${d.unit}.`;
  return d.note ? `${amount} ${PRICE_NOTE[d.note]}` : amount;
}

/**
 * One sentence per policy type, from `cancellationPolicyBeforeQuote` (the
 * words the widget and checkout already use). The free-text
 * `cancellationPolicy` is supplier text and is not read here.
 *
 * `selfService` (the "You can cancel yourself from Manage booking" line) is
 * true only when the listing has a free-cancellation window, is not
 * open-dated, and is paid online.
 */
export function cancellationSummary(
  a: Pick<Activity, "freeCancellationHours" | "openDatedTicket" | "cancellationPolicy">,
  mode: FulfilmentMode,
): { sentence: string; selfService: boolean } {
  const openDated = a.openDatedTicket === true;
  return {
    sentence: cancellationPolicyBeforeQuote(a.freeCancellationHours, { openDatedTicket: openDated }),
    selfService: a.freeCancellationHours > 0 && !openDated && mode === "instant",
  };
}

const URL_RE = /https?:\/\/|\bwww\./i;
const OUR_WEBSITE_RE = /our website/i;
/** A host name: labels of letters, digits or hyphens, ending in a lower-case top-level label. */
const DOMAIN_RE = /\b(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[a-z]{2,24}\b/g;

function siteHost(): string {
  try {
    return new URL(siteConfig.siteUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function hasOutsideDomain(text: string, host: string): boolean {
  for (const m of text.match(DOMAIN_RE) ?? []) {
    const d = m.toLowerCase().replace(/^www\./, "");
    if (!host || (d !== host && !d.endsWith(`.${host}`))) return true;
  }
  return false;
}

/**
 * Drops an entry whose question or answer contains a URL, a domain that is
 * not the site's own host, or "our website" (supplier text sending customers
 * elsewhere, FR-13). The same filtered array feeds the accordion and the
 * FAQPage JSON-LD.
 */
export function customerSafeFaqs(faqs: Faq[]): Faq[] {
  const host = siteHost();
  return faqs.filter((f) =>
    [f.q, f.a].every((t) => !URL_RE.test(t) && !OUR_WEBSITE_RE.test(t) && !hasOutsideDomain(t, host)),
  );
}
