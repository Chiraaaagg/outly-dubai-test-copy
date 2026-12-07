/**
 * URL scrubbing for third-party analytics (analytics plan, section 2.6).
 *
 * Before a URL is handed to GA4 (and later PostHog) its query string is cut
 * down to an allow-list: campaign parameters, ad click ids and the public
 * catalogue filters. Everything else is dropped, because a query string can
 * carry an inquiry reference (`?ref=`), a post-login path (`?next=`), an
 * e-mail address pasted into a campaign link, or a token. The fragment is
 * always dropped (`/t` carries a bearer token there).
 *
 * Pure and free of browser globals, so it runs in unit tests and on the
 * server alike.
 */

/** Query parameters that may leave the browser with a URL. Everything else is removed. */
export const ALLOWED_QUERY_PARAMS: ReadonlySet<string> = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "gclid",
  "fbclid",
  // Public catalogue filters and search (src/app/search, category pages).
  "q",
  "category",
  "sort",
  "duration",
  "maxPrice",
  "priceCcy",
]);

const MAX_VALUE_LENGTH = 100;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** Six or more digits in a row (a phone number or reference typed into search). */
const LONG_DIGITS = /\d{6,}/;

/**
 * The URL with only allow-listed query parameters, no fragment, and no
 * user-info. A value that looks like an e-mail address is dropped even on an
 * allowed key. Returns `undefined` for anything that is not an absolute
 * http(s) URL, so a caller never forwards a malformed value.
 */
export function scrubUrl(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;

  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) continue;
    if (EMAIL_LIKE.test(value)) continue;
    if (key === "q" && LONG_DIGITS.test(value)) continue;
    kept.append(key, value.slice(0, MAX_VALUE_LENGTH));
  }
  const query = kept.toString();
  return `${url.protocol}//${url.host}${url.pathname}${query ? `?${query}` : ""}`;
}
