import { redirect } from "next/navigation";

/**
 * The saved list moved to the public `/saved` (frontend review 140, Batch 7,
 * package B7-3; owner decision D-14): it lives in this browser, so it needs no
 * sign-in. Old links and bookmarks land there.
 *
 * `next.config.mjs` now redirects `/account/saved` and `/account/wishlist` to
 * `/saved` before any gate (owner approval, 2 Dec 2026), so guests are not
 * sent to sign-in. This page stays as a fallback.
 */
export default function AccountSavedRedirect(): never {
  redirect("/saved");
}
