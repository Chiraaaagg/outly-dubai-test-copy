/**
 * Error digest of `CatalogUnavailableError` (src/lib/catalog/server.ts): the
 * catalogue could not be read in production and there was no real snapshot
 * to serve. Next passes a digest that is already set through to the route
 * error boundary unchanged, so src/app/error.tsx can show the short "couldn't
 * load activities" state. No server imports here: the error boundary is a
 * client component.
 */
export const CATALOG_UNAVAILABLE_DIGEST = "OUTLYY_CATALOG_UNAVAILABLE";
