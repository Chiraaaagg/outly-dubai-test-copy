import { Inter } from "next/font/google";

/**
 * Stand-in for the site face where the licensed file is absent: the public
 * test copy, which never receives the private-only `fonts/` folder (see
 * ./licensed.ts and fonts/README.md). Inter is under the SIL Open Font
 * License. It only keeps builds and tests working there; next.config.mjs
 * refuses to use it in any Vercel build, so the live site never shows it.
 */
export const siteFont = Inter({
  subsets: ["latin", "latin-ext"],
  variable: "--font-site",
  display: "swap",
});
