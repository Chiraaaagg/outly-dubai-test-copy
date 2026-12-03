/**
 * The OUTLYY voucher lockup (`public/brand/outlyy-voucher-lockup.svg`, viewBox 300 × 64) as vector path data, so the
 * fiscal PDF draws the logo with `drawSvgPath` and needs no image, font or file read at run time (spec 126 §2.2).
 *
 * The strings are copied verbatim from the SVG file; a unit test checks they still match it. When the lockup changes,
 * copy the new path data here and give the fiscal layout a new `templateVersion`.
 */

/** The ticket stub, `<path fill="#14101F">` at the root of the SVG. */
export const LOCKUP_STUB_PATH =
  "M10 0H62A10 10 0 0 1 72 10V25.0A7 7 0 0 0 72 39.0V54A10 10 0 0 1 62 64H10A10 10 0 0 1 0 54V39.0A7 7 0 0 0 0 25.0V10A10 10 0 0 1 10 0Z";

/** The ring inside the stub, `<path fill="#FFFFFF">` in `translate(13.846 9.846) scale(0.69231)`. */
export const LOCKUP_RING_PATH = "M54 34A24 24 0 1 1 30 10A5 5 0 0 1 30 20A14 14 0 1 0 44 34A5 5 0 0 1 54 34Z";

/** The wordmark "O" ring, first `<path fill="#14101F">` in `translate(98.00 49.32) scale(0.04891)`. */
export const LOCKUP_WORD_RING_PATH = "M688 -330A344 344 0 1 1 344 -674A78 78 0 0 1 344 -518A188 188 0 1 0 532 -330A78 78 0 0 1 688 -330Z";

/** The letters "UTLYY", second `<path fill="#14101F">` in the same group as the wordmark ring. */
export const LOCKUP_LETTERS_PATH =
  "M1078.29 14Q1017 14 969.14 1.36Q921.29 -11.29 886.29 -35.29Q851.29 -59.29 828.36 -93.14Q805.43 -127 794.21 -169.36Q783 -211.71 783 -261.43V-660H945V-267.29Q945 -218.43 960 -187.57Q975 -156.71 1004.43 -142.64Q1033.86 -128.57 1077.57 -128.57Q1122.29 -128.57 1151.71 -142.64Q1181.14 -156.71 1196.14 -187.43Q1211.14 -218.14 1211.14 -267.29V-660H1372.43V-261.43Q1372.43 -130.71 1299.21 -58.36Q1226 14 1078.29 14Z M1595.14 0V-660H1757.14V0ZM1410.71 -524.86V-660H1942.29V-524.86Z M1983.71 0V-660H2145V0ZM2012.43 0V-135.86H2408.86V0Z M2521.29 0V-207.86L2282.71 -660H2476.14L2600.14 -352.43H2605L2728.71 -660H2920.14L2683.29 -209.29V0Z M3147.29 0V-207.86L2908.71 -660H3102.14L3226.14 -352.43H3231L3354.71 -660H3546.14L3309.29 -209.29V0Z";

/** Lockup size in SVG units. */
export const LOCKUP_VIEWBOX = { width: 300, height: 64 } as const;

/**
 * The placement of each part in SVG units of the lockup (y down from its top edge), from the SVG's group transforms.
 * Circles are given by their centre and radius after the transform.
 */
export const LOCKUP_GEOMETRY = {
  ring: { x: 13.846, y: 9.846, scale: 0.69231 },
  stubSun: { cx: 47.769, cy: 20.231, r: 6.231 },
  perforation: { x: 84, y1: 10, y2: 54, width: 1.5, dash: 3 },
  word: { x: 98, y: 49.32, scale: 0.04891 },
  wordSun: { cx: 127.835, cy: 20.17, r: 6.163 },
} as const;

/** Brand colours used by the lockup. */
export const LOCKUP_COLOURS = { ink: "#14101F", paper: "#FFFFFF", sun: "#FF6A13" } as const;
