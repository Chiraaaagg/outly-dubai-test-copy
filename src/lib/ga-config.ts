/**
 * The Google Analytics 4 measurement id, under one name (doc 29 Batch 1c, D4
 * in docs/backend/29b-investigation-notes/50-security-reliability.md).
 *
 * The only name is `NEXT_PUBLIC_GA_MEASUREMENT_ID`. A deprecated second name
 * for the same id was read as a fallback until production had the canonical
 * name set; that fallback is gone (analytics batch O6). Every reader (the head
 * tag in src/app/layout.tsx, the CSP in src/proxy.ts, the GA4 forwarder) goes
 * through `gaMeasurementId()`, so they cannot disagree.
 *
 * A value that is not a GA4 id (`G-` and letters or digits) counts as unset,
 * so the `G-` placeholder once shipped in `.env.example` cannot turn on a
 * broken tag. The id is public (it ships in the page); it is never logged.
 *
 * The env name is written out literally below so Next.js can inline it
 * wherever this runs.
 */

const GA4_ID = /^G-[A-Z0-9]{4,20}$/i;

/** The trimmed value when it is a GA4 id, else undefined. Exported for tests. */
export function cleanGaMeasurementId(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t && GA4_ID.test(t) ? t : undefined;
}

export function gaMeasurementId(): string | undefined {
  return cleanGaMeasurementId(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID);
}
