import localFont from "next/font/local";

/**
 * The site face: Clash Grotesk, the face of the TripNavigate family page (owner
 * decision 22 Dec 2026), for headings and text alike. One official variable
 * file covers weights 200 to 700.
 *
 * The file lives in the private-only top-level `fonts/` folder, never under
 * `src/`: its licence (ITF Free Font License) allows self-hosting on our own
 * site but forbids changing the file or publishing it in any public
 * repository, and the public test copy exports `src/` byte for byte. Read
 * `fonts/README.md` before touching it.
 *
 * `next/font/local` serves the file unchanged from `/_next/static/media/`
 * (the storefront CSP allows fonts from 'self' only) and builds a
 * size-adjusted Arial fallback, so the swap moves the text as little as
 * possible.
 *
 * Imported as `@site-font`: next.config.mjs resolves that to this module when
 * the file is present and to ./stand-in.ts when it is not (the public test
 * copy). Both export the same `siteFont`.
 */
export const siteFont = localFont({
  src: "../../../fonts/ClashGrotesk-Variable.woff2",
  variable: "--font-site",
  weight: "200 700",
  style: "normal",
  display: "swap",
  adjustFontFallback: "Arial",
});
