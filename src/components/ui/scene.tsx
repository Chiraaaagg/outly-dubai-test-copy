import { cn } from "@/lib/utils";

/**
 * Scene — OUTLYY's media frame.
 *
 * Keeps the component API the rest of the app uses (`src`, `alt`, `scrim`,
 * `priority`); `surface` and `label` are optional additions. `src` may be:
 *
 *  - an http(s) URL — a supplier (operator) photo, rendered as-is
 *  - an image ref `img:<kind>:<slug>:<index>` (the catalogue data) — resolved
 *    through the curated manifest in `src/lib/images/manifest.ts`
 *  - a bare scene key ("dune-sunset") — legacy; mapped to a matching photo
 *
 * Photo policy (frontend review 140, FR-25; preview spec section 1, "Photos";
 * build plan 11, B5-0):
 *
 *  - Operator photo first. An http(s) URL is the operator's own photo and is
 *    shown on every surface.
 *  - Stock (Pexels) only on editorial surfaces. A product (a listing or a
 *    package: `img:activity:…`, `img:combo:…`) never shows a stock photo under
 *    its name; with no operator photo it shows the branded tile.
 *  - No closest-match photo. A manifest entry marked `manual` (Pexels has no
 *    photo of the exact venue) shows the branded tile on every surface.
 *  - No cartoon scene on a product. The illustrated scene is never drawn by
 *    `Scene`; an unknown key shows the branded tile.
 *  - Never the same stock photo twice on one page: callers compare
 *    `photoKeyFor(src)` before choosing a second editorial photo.
 *
 * The branded tile: shell ground, the listing name in display type, and the
 * small OUTLYY mark. It is what a missing photo looks like.
 *
 * Delivery: curated Pexels photo ids are served straight from the Pexels
 * image CDN (responsive `srcset`, `fit=crop` at the frame ratio, lazy by
 * default, `fetchpriority=high` when `priority`). An editorial ref without a
 * curated id goes through `/api/images/...`, which resolves and caches a
 * Pexels search server-side.
 *
 * No captions, credits or overlays are ever drawn inside a photo frame.
 */
import { FRAME_RATIO, SRCSET_WIDTHS, imageSpecFor, parseImageRef, pexelsCdnUrl, resizableRemoteUrl } from "@/lib/images/manifest";

type Motif =
  | "skyline"
  | "dunes"
  | "waves"
  | "boat"
  | "splash"
  | "park"
  | "garden"
  | "dome"
  | "torus"
  | "frame"
  | "balloon"
  | "heli"
  | "camp"
  | "market";

interface SceneDef {
  motif: Motif;
  /** Sky gradient: [top, bottom] */
  sky: [string, string];
  /** Foreground silhouette colour */
  fg: string;
  /** Accent (sun, moon, lights) */
  accent: string;
  /** Mid layer */
  mid: string;
}

const SCENES: Record<string, SceneDef> = {
  "skyline-gold": { motif: "skyline", sky: ["#FFD79A", "#FF9A4D"], mid: "#FF7A2F", fg: "#5C2B12", accent: "#FFF3D6" },
  "skyline-night": { motif: "skyline", sky: ["#2B1F4A", "#0F0B1E"], mid: "#3E2C6B", fg: "#120D24", accent: "#FFC24B" },
  "dune-sunset": { motif: "dunes", sky: ["#FFC46B", "#FF6A3D"], mid: "#E4562A", fg: "#7A2E12", accent: "#FFF0C9" },
  "dune-calm": { motif: "dunes", sky: ["#FDE8C6", "#F6C98A"], mid: "#E7A867", fg: "#9A6234", accent: "#FFFDF5" },
  "camp-night": { motif: "camp", sky: ["#3A2559", "#150F2B"], mid: "#4B2F6E", fg: "#1B1233", accent: "#FFB43F" },
  "camp-luxe": { motif: "camp", sky: ["#2A2044", "#100C22"], mid: "#3B2C5C", fg: "#150F2B", accent: "#F3D9A4" },
  "camel-caravan": { motif: "dunes", sky: ["#FFB765", "#F2703C"], mid: "#D9522B", fg: "#6E2A12", accent: "#FFEEC4" },
  "quad-dust": { motif: "dunes", sky: ["#FFD79A", "#F58B4C"], mid: "#DE6A34", fg: "#7C3617", accent: "#FFF6E0" },
  "balloon-dawn": { motif: "balloon", sky: ["#FFD3C0", "#FF9A7A"], mid: "#E9744F", fg: "#8A3B25", accent: "#FFF6E8" },
  "marina-dusk": { motif: "waves", sky: ["#FFB27A", "#7B4CA8"], mid: "#3F2A6B", fg: "#141033", accent: "#FFD87A" },
  "dhow-lights": { motif: "boat", sky: ["#2E2258", "#120E28"], mid: "#00A6A0", fg: "#0C0A1E", accent: "#FFC24B" },
  "yacht-deck": { motif: "boat", sky: ["#8FE4DC", "#00A6A0"], mid: "#046E6A", fg: "#04302F", accent: "#FFF6E0" },
  "jetski-spray": { motif: "splash", sky: ["#9BE7E0", "#16B8AE"], mid: "#00807C", fg: "#03403E", accent: "#FFFFFF" },
  "water-splash": { motif: "splash", sky: ["#BDF0EA", "#4BCFC5"], mid: "#00A6A0", fg: "#065653", accent: "#FFFFFF" },
  "aquarium-blue": { motif: "waves", sky: ["#7FD6EE", "#1E7FA8"], mid: "#0C5C7E", fg: "#052F42", accent: "#C9F2EE" },
  "park-neon": { motif: "park", sky: ["#5B2A8C", "#241247"], mid: "#8B3FC9", fg: "#170B2E", accent: "#FF5FA2" },
  "aya-glow": { motif: "park", sky: ["#3D2A7A", "#150E33"], mid: "#6B3FD1", fg: "#0F0A26", accent: "#4BCFC5" },
  "stage-blue": { motif: "park", sky: ["#243B7A", "#0D1330"], mid: "#2F55B8", fg: "#080C1F", accent: "#FFC24B" },
  "night-market": { motif: "market", sky: ["#4A2A5E", "#1B1030"], mid: "#7A3F8C", fg: "#120A22", accent: "#FFB43F" },
  "garden-bloom": { motif: "garden", sky: ["#FFE3EF", "#FFB3C7"], mid: "#FF7FA2", fg: "#8A2E4C", accent: "#FFF7E4" },
  "frame-gold": { motif: "frame", sky: ["#FFE0A8", "#FFA24D"], mid: "#E9902F", fg: "#6E4212", accent: "#FFF6DF" },
  "museum-torus": { motif: "torus", sky: ["#DCE6F5", "#9FB6D8"], mid: "#6C86AE", fg: "#33415C", accent: "#FF6A13" },
  "mosque-white": { motif: "dome", sky: ["#DDE9F7", "#A9C4E4"], mid: "#7E9BC4", fg: "#3C4E6B", accent: "#FFF9F0" },
  "city-tour": { motif: "skyline", sky: ["#CFE6F7", "#8FBEDF"], mid: "#5C90BC", fg: "#28405C", accent: "#FF9A4D" },
  "family-day": { motif: "park", sky: ["#FFE9C4", "#FFC48F"], mid: "#FF9A5E", fg: "#8A4224", accent: "#00A6A0" },
  "luxury-night": { motif: "skyline", sky: ["#241B3A", "#0E0A1C"], mid: "#3A2C5E", fg: "#0B0817", accent: "#F3D9A4" },
  "heli-sky": { motif: "heli", sky: ["#BFDDF2", "#6FA8D6"], mid: "#3E76A8", fg: "#1D3A57", accent: "#FF6A13" },
};

// "skyline-gold" is defined in SCENES just above.
const FALLBACK: SceneDef = SCENES["skyline-gold"]!;

/**
 * Where the frame sits. `product`: a listing or package (cards, galleries,
 * cart rows); stock is never shown. `editorial`: a hero, category or
 * collection surface; curated stock is allowed.
 */
export type SceneSurface = "product" | "editorial";

export interface SceneProps {
  /** Scene key from the catalogue, or an http(s) URL for real photography. */
  src: string;
  alt: string;
  className?: string;
  /** Renders a soft dark scrim so overlaid text stays readable. */
  scrim?: boolean;
  priority?: boolean;
  /** Overrides the surface read from `src` (see `sceneSurfaceFor`). */
  surface?: SceneSurface;
  /** Name printed on the branded tile when there is no photo. Defaults to `alt`. */
  label?: string;
}

/** Ref kinds that name something a visitor books: no stock under their name. */
const PRODUCT_KINDS: ReadonlySet<string> = new Set(["activity", "combo"]);

/**
 * The surface a `src` implies when the caller does not say: listing and
 * package refs are products; category, collection, attraction, landing refs
 * and bare scene keys are editorial. An http(s) URL is an operator photo and
 * is shown on either surface.
 */
export function sceneSurfaceFor(src: string): SceneSurface {
  const ref = parseImageRef(src);
  return ref && PRODUCT_KINDS.has(ref.kind) ? "product" : "editorial";
}

/** What a frame will show. Pure: the decision `Scene` renders, exported for tests and page checks. */
export type SceneSource =
  | { type: "operator"; url: string }
  | { type: "stock"; photoId: number }
  | { type: "search"; base: string }
  | { type: "tile" };

export function sceneSourceFor(src: string, surface: SceneSurface = sceneSurfaceFor(src)): SceneSource {
  if (/^https?:\/\//.test(src)) return { type: "operator", url: src };
  if (surface === "product") return { type: "tile" };

  const resolved = imageSpecFor(src);
  if (resolved) {
    const { spec, ref } = resolved;
    // Closest match: Pexels has no photo of the exact venue. Never shown.
    if (spec.manual) return { type: "tile" };
    const photoId = spec.photos[ref.index];
    if (photoId) return { type: "stock", photoId };
    if (ref.kind === "scene") return { type: "tile" };
    return { type: "search", base: `/api/images/${ref.kind}/${encodeURIComponent(ref.slug)}/${ref.index}` };
  }

  // An editorial `img:` ref with no manifest entry (created in the admin
  // console): the API route searches Pexels by its title.
  const ref = parseImageRef(src);
  if (ref && ref.kind !== "scene") {
    return { type: "search", base: `/api/images/${ref.kind}/${encodeURIComponent(ref.slug)}/${ref.index}` };
  }
  return { type: "tile" };
}

/**
 * One key per distinct photo, so a page can keep a stock photo from appearing
 * twice (two refs can resolve to the same Pexels id). Null for the branded
 * tile, which may repeat.
 */
export function photoKeyFor(src: string, surface?: SceneSurface): string | null {
  const s = sceneSourceFor(src, surface);
  if (s.type === "operator") return s.url;
  if (s.type === "stock") return `pexels:${s.photoId}`;
  if (s.type === "search") return s.base;
  return null;
}

const SIZES = "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw";

function Photo({
  srcFor,
  alt,
  className,
  scrim,
  priority,
  fixed,
}: { srcFor: (w: number) => string; fixed?: boolean } & Omit<SceneProps, "src">) {
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={srcFor(800)}
      // `fixed` means this source cannot produce per-width renditions. Omitting
      // the srcset then tells the browser the truth, instead of offering it a
      // choice between four copies of the same file.
      srcSet={fixed ? undefined : SRCSET_WIDTHS.map((w) => `${srcFor(w)} ${w}w`).join(", ")}
      sizes={fixed ? undefined : SIZES}
      alt={alt}
      width={800}
      height={Math.round(800 * FRAME_RATIO)}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : "auto"}
      decoding="async"
      className={cn("h-full w-full object-cover", className)}
    />
  );
  if (!scrim) return img;
  return (
    <span className="relative block h-full w-full">
      {img}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgba(20,16,31,0)_35%,rgba(20,16,31,0.72)_100%)]"
      />
    </span>
  );
}

export function Scene({ src, alt, className, scrim, priority, surface, label }: SceneProps) {
  const source = sceneSourceFor(src, surface);
  switch (source.type) {
    case "operator":
      // Imported supplier images. When the URL carries a resizable transform we
      // ask for the width each srcset entry claims; when it does not, we pass
      // `fixed` so no srcset is emitted at all. Declaring four widths that all
      // resolve to the same file is worse than declaring none — the browser
      // believes it is choosing and downloads the largest every time, which is
      // how a 400px card ended up fetching a 3840px image.
      return (
        <Photo
          srcFor={(w) => resizableRemoteUrl(source.url, w) ?? source.url}
          fixed={!resizableRemoteUrl(source.url, SRCSET_WIDTHS[0])}
          alt={alt}
          className={className}
          scrim={scrim}
          priority={priority}
        />
      );
    case "stock":
      return <Photo srcFor={(w) => pexelsCdnUrl(source.photoId, w)} alt={alt} className={className} scrim={scrim} priority={priority} />;
    case "search":
      return <Photo srcFor={(w) => `${source.base}?w=${w}`} alt={alt} className={className} scrim={scrim} priority={priority} />;
    case "tile":
      return <BrandedTile label={label ?? alt} className={className} scrim={scrim} />;
  }
}

/**
 * The branded tile: what a missing photo looks like (preview spec section 1).
 * Shell ground, the name in display type at the foot, the OUTLYY mark in the
 * corner. Fills its frame; the caller sets the ratio and radius, as for a
 * photo. With a name it is an image named by it; without one it is hidden
 * from assistive tech, like `alt=""`.
 *
 * With `scrim` the caller prints its own heading over the frame (a hero), so
 * the tile draws the same dark scrim as a photo and no name of its own.
 */
export function BrandedTile({ label, className, scrim }: { label?: string; className?: string; scrim?: boolean }) {
  const name = label?.trim();
  return (
    <span
      {...(name ? { role: "img", "aria-label": name } : { "aria-hidden": true })}
      className={cn(
        "relative flex h-full w-full flex-col justify-end overflow-hidden bg-shell p-3.5 pr-12 text-ink-800",
        className,
      )}
    >
      {scrim && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgba(20,16,31,0)_35%,rgba(20,16,31,0.72)_100%)]"
        />
      )}
      {name && !scrim && (
        <span aria-hidden="true" className="line-clamp-3 font-display text-[1.0625rem] font-bold leading-[1.2] tracking-[-0.01em]">
          {name}
        </span>
      )}
      <TileMark className={cn("absolute right-3 h-[26px] w-[26px]", scrim ? "top-3" : "bottom-3")} />
    </span>
  );
}

/**
 * The OUTLYY logomark, geometry copied from `BrandMark` in
 * `components/layout/logo.tsx` (64-unit grid). Kept local so this module stays
 * free of client imports: the image API route imports it on the server.
 */
function TileMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <path fill="#14101F" d="M54 34A24 24 0 1 1 30 10A5 5 0 0 1 30 20A14 14 0 1 0 44 34A5 5 0 0 1 54 34Z" />
      <circle fill="#FF6A13" cx={49} cy={15} r={9} />
    </svg>
  );
}

export const sceneKeys = Object.keys(SCENES);

/** Colours for a scene key — used by the API route to build the last-resort SVG without React. */
export function sceneDef(key: string): SceneDef {
  return SCENES[key] ?? FALLBACK;
}

/** Minimal SVG string (gradient sky, sun, dune silhouette) for the image API fallback. */
export function sceneSvgString(key: string): string {
  const d = sceneDef(key);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260" preserveAspectRatio="xMidYMid slice" role="img" aria-label=""><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${d.sky[0]}"/><stop offset="100%" stop-color="${d.sky[1]}"/></linearGradient></defs><rect width="400" height="260" fill="url(#s)"/><circle cx="300" cy="86" r="34" fill="${d.accent}" opacity="0.9"/><path d="M0 172c60-30 104 10 158-4s96-46 152-26 90 14 90 14v104H0z" fill="${d.mid}"/><path d="M0 214c72-34 118 6 176-8s104-32 164-14 60 12 60 12v56H0z" fill="${d.fg}" opacity="0.88"/></svg>`;
}
