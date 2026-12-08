/**
 * Google Search Console ownership token for the root layout's metadata
 * (`verification.google`, rendered as `<meta name="google-site-verification">`).
 *
 * DNS TXT verification on the domain is preferred; this is the code fallback.
 * The token comes from `GOOGLE_SITE_VERIFICATION`, a server-side env var read
 * at build time (not NEXT_PUBLIC: it only needs to reach the prerendered HTML,
 * never the client bundle). Reading it does not make the layout dynamic.
 *
 * Anything other than 10 to 100 letters, digits, `_` or `-` after trimming
 * counts as unset, so a stray value can never inject markup into the head.
 */

const TOKEN = /^[A-Za-z0-9_-]{10,100}$/;

/** The trimmed token when valid, else undefined. */
export function googleSiteVerification(raw: string | undefined): string | undefined {
  const t = raw?.trim();
  return t && TOKEN.test(t) ? t : undefined;
}

/** `{ verification: { google } }` when the token is valid, else `{}`, for spreading into `metadata`. */
export function siteVerificationMetadata(raw: string | undefined): { verification?: { google: string } } {
  const google = googleSiteVerification(raw);
  return google ? { verification: { google } } : {};
}
