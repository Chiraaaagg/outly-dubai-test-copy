/**
 * Microsoft Clarity and PostHog configuration, in one small module with no
 * browser code, so the loaders and the CSP in `src/proxy.ts` (edge runtime)
 * read the same values and cannot disagree (analytics plan, batches O3, O4).
 *
 * Both ids are public (they ship in the page) and are never logged. A value of
 * the wrong shape counts as unset, so a placeholder can never turn on a broken
 * tag or open a CSP origin. The env names are written out literally so
 * Next.js inlines them wherever this runs.
 */

/** Clarity project ids are short lowercase alphanumeric strings. */
const CLARITY_ID = /^[a-z0-9]{6,20}$/;
/** PostHog project keys are public: `phc_` followed by letters and digits. */
const POSTHOG_KEY = /^phc_[A-Za-z0-9]{16,80}$/;

/** The trimmed value when it is a Clarity project id, else null. Exported for tests. */
export function cleanClarityId(v: string | undefined): string | null {
  const t = v?.trim();
  return t && CLARITY_ID.test(t) ? t : null;
}

/** The trimmed value when it is a PostHog project key, else null. Exported for tests. */
export function cleanPosthogKey(v: string | undefined): string | null {
  const t = v?.trim();
  return t && POSTHOG_KEY.test(t) ? t : null;
}

/** `NEXT_PUBLIC_CLARITY_ID`, or null: no tag and no CSP origins. */
export function clarityProjectId(): string | null {
  return cleanClarityId(process.env.NEXT_PUBLIC_CLARITY_ID);
}

/** `NEXT_PUBLIC_POSTHOG_KEY`, or null: no library and no CSP origins. */
export function posthogKey(): string | null {
  return cleanPosthogKey(process.env.NEXT_PUBLIC_POSTHOG_KEY);
}

/** EU cloud ingestion host. Fixed, not configurable: the CSP allows exactly this origin and its assets host. */
export const POSTHOG_API_HOST = "https://eu.i.posthog.com";
/** Where PostHog serves remote config for the EU host. */
export const POSTHOG_ASSETS_HOST = "https://eu-assets.i.posthog.com";

/**
 * CSP sources (analytics plan, O3 and O4). Clarity's tag is served from
 * www.clarity.ms and loads its script from scripts.clarity.ms; recordings are
 * posted to a *.clarity.ms collector. `c.bing.com` is deliberately not
 * listed: it sets Microsoft's `MUID` advertising cookie, and Clarity runs with
 * advertising consent denied. Not listing it does not block it: the
 * storefront's img-src already allows any https: image, so an image beacon
 * to c.bing.com would still load. The protection is Clarity honouring
 * `ad_Storage: denied`; confirm in production that no c.bing.com request is
 * made (analytics plan O3 verification step). PostHog is bundled, so it needs no script
 * source, only the ingestion host and the assets host that serves its remote
 * config.
 */
export const CLARITY_SCRIPT_SRC = "https://www.clarity.ms https://*.clarity.ms";
export const CLARITY_CONNECT_SRC = "https://*.clarity.ms";
export const CLARITY_IMG_SRC = "https://*.clarity.ms";
export const POSTHOG_CONNECT_SRC = `${POSTHOG_API_HOST} ${POSTHOG_ASSETS_HOST}`;
