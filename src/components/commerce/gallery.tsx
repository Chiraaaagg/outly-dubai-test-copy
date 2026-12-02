"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { Expand, Play } from "lucide-react";
import { BrandMark } from "@/components/layout/logo";
import { Scene } from "@/components/ui/scene";
import { cn } from "@/lib/utils";
import {
  GalleryViewer,
  photoAlt,
  photoCaption,
  photoStatus,
  toGalleryPhotos,
  type GalleryImageInput,
} from "./gallery-viewer";

/**
 * ADP gallery.
 *
 * Mobile: a swipeable snap rail with a "1 of 6" position, no thumbnails and no
 * arrows, because on a 360px screen the image is the page.
 * Desktop: a mosaic with the first photo at 2x and a "View all" button.
 * Every photo opens the photo viewer (`GalleryViewer`, owner pick 20), which
 * lives in the shared `Sheet`, so this file has no dialog of its own
 * (FR-36): keyboard arrows, Escape, focus back to the tile that opened it.
 *
 * Each photo is shown once: a listing with three photos fills a three-photo
 * mosaic and is never padded with repeats (FR-25). Photos the record marks as
 * the operator's come first; a photo it marks as illustrative carries the
 * caption "Illustrative photo". No image field says either today (B-18), so
 * today the order is the record's and no caption is printed.
 *
 * A listing with no usable photo at all shows one plain branded tile: shell
 * ground, the listing name in display type, the small OUTLYY mark (frontend
 * review 140, preview "Photos"; package B3-4). Never one picture repeated to
 * fill the mosaic.
 *
 * Batch 3 review S3: the tile does not replace a listing's own gallery on a
 * guess about whose photos they are (a URL's shape says nothing about it,
 * B-18). Curated and imported galleries show as before; when a field says
 * which photos are the operator's, the rule "no operator photo, branded tile"
 * can use it. Open owner question, recorded in the batch report.
 */

/** The tile shown instead of the gallery when the listing has no usable photo. Decorative: the page's H1 names the listing. */
function BrandedTile({ name }: { name: string }) {
  return (
    <div
      aria-hidden="true"
      data-gallery="branded"
      className="flex aspect-[16/9] w-full flex-col justify-between rounded-[var(--radius-tile)] bg-shell p-5 sm:aspect-auto sm:h-[16rem] sm:p-8"
    >
      <BrandMark className="h-8 w-8" />
      <p className="max-w-[24ch] font-display text-2xl font-bold leading-tight text-ink-900 sm:text-[2rem]">{name}</p>
    </div>
  );
}

/** Secondary tiles beside the first photo in the desktop mosaic, for a number of photos. */
export function mosaicTileCount(count: number): number {
  if (count >= 5) return 4;
  return Math.max(0, Math.min(count - 1, 2));
}

/**
 * Keyboard focus on a photo tile: an ink band at the edge and a white band
 * inside it, so the ring shows on a dark or a light photo.
 */
export const TILE_FOCUS_CLASS =
  "outline-none focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-[-6px] focus-visible:outline-white focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:shadow-[inset_0_0_0_3px_var(--color-ink-900)]";

function Caption({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null;
  return (
    <span
      className={cn(
        "pointer-events-none absolute rounded-full bg-ink-900/75 px-2.5 py-1 text-2xs font-semibold text-white",
        className,
      )}
    >
      {text}
    </span>
  );
}

export function Gallery({
  images,
  alt,
  video,
  badge,
  title = "Photos",
  name,
}: {
  /** Image refs, or records that can say whose photo it is (`GalleryPhoto`). */
  images: readonly GalleryImageInput[];
  alt: string;
  video?: string;
  badge?: ReactNode;
  /** Title of the photo viewer. */
  title?: string;
  /** The listing name on the branded tile shown when the listing has no usable photo (default `alt`). */
  name?: string;
}) {
  const photos = toGalleryPhotos(images);
  const count = photos.length;
  const [railIndex, setRailIndex] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);

  const [lead] = photos;
  if (!lead) return <BrandedTile name={name ?? alt} />;

  // Focus the tile before opening, so the viewer returns focus to it on close
  // (some browsers do not focus a button on click).
  const openAt = (i: number) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.focus();
    setViewer(i);
  };

  const tiles = mosaicTileCount(count);
  const secondary = photos.slice(1, 1 + tiles);

  return (
    <>
      {/* Mobile */}
      <div className="relative sm:hidden">
        <div
          role="group"
          aria-label={`${alt}, photos`}
          className="rail -mx-4"
          onScroll={(e) => {
            const el = e.currentTarget;
            setRailIndex(Math.min(count - 1, Math.round(el.scrollLeft / el.clientWidth)));
          }}
        >
          {photos.map((photo, i) => (
            <button
              key={photo.src}
              type="button"
              onClick={openAt(i)}
              className={cn("rail-item relative block aspect-[4/3] w-screen", TILE_FOCUS_CLASS)}
            >
              <Scene src={photo.src} alt={photoAlt(alt, i)} priority={i === 0} />
              <span className="sr-only">{`, open photo ${photoStatus(i, count)}`}</span>
              <Caption text={photoCaption(photo)} className="bottom-3 left-3" />
            </button>
          ))}
        </div>
        {badge && <div className="absolute left-3 top-3">{badge}</div>}
        {count > 1 ? (
          <p
            aria-hidden="true"
            className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-ink-900/75 px-2.5 py-1 text-2xs font-bold text-white tnum"
          >
            {photoStatus(railIndex, count)}
          </p>
        ) : null}
      </div>

      {/* Desktop mosaic. Height lives on the grid, not as an aspect ratio on the
          first photo (a `row-span-2` cell with its own ratio fights implicit row
          sizing). Columns follow the number of tiles shown, so the mosaic has no
          hole and no repeated photo. */}
      <div
        className={cn(
          "relative hidden h-[22rem] gap-2 sm:grid sm:grid-rows-2 lg:h-[27rem]",
          tiles === 0 ? "sm:grid-cols-1" : tiles >= 4 ? "sm:grid-cols-4" : "sm:grid-cols-3",
        )}
      >
        <button
          type="button"
          onClick={openAt(0)}
          className={cn(
            "relative row-span-2 h-full overflow-hidden",
            TILE_FOCUS_CLASS,
            tiles === 0 ? "col-span-1 rounded-[var(--radius-tile)]" : "col-span-2 rounded-l-[var(--radius-tile)]",
          )}
        >
          <Scene src={lead.src} alt={photoAlt(alt, 0)} priority />
          <span className="sr-only">{`, open photo ${photoStatus(0, count)}`}</span>
          {video && (
            <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-ink-900">
                <Play className="ml-0.5 h-6 w-6 fill-current" />
              </span>
            </span>
          )}
          <Caption text={photoCaption(lead)} className="bottom-4 left-4" />
        </button>
        {secondary.map((photo, j) => {
          const i = j + 1;
          return (
            <button
              key={photo.src}
              type="button"
              onClick={openAt(i)}
              className={cn(
                "relative h-full overflow-hidden",
                TILE_FOCUS_CLASS,
                secondary.length === 1 && "row-span-2 rounded-r-[var(--radius-tile)]",
                secondary.length > 1 && j === (tiles >= 4 ? 1 : 0) && "rounded-tr-[var(--radius-tile)]",
                secondary.length > 1 && j === secondary.length - 1 && "rounded-br-[var(--radius-tile)]",
              )}
            >
              <Scene src={photo.src} alt={photoAlt(alt, i)} />
              <span className="sr-only">{`, open photo ${photoStatus(i, count)}`}</span>
              <Caption text={photoCaption(photo)} className="bottom-3 left-3" />
            </button>
          );
        })}
        {badge && <div className="absolute left-4 top-4">{badge}</div>}
        {count > 1 ? (
          <button
            type="button"
            onClick={openAt(0)}
            className="absolute bottom-4 right-4 flex min-h-11 items-center gap-1.5 rounded-full bg-paper px-3.5 py-2 text-sm font-bold text-ink-900 shadow-[var(--shadow-lift)]"
          >
            <Expand aria-hidden="true" className="h-4 w-4" />
            {`View all ${count}`}
          </button>
        ) : null}
      </div>

      <GalleryViewer
        open={viewer !== null}
        onClose={() => setViewer(null)}
        photos={photos}
        index={viewer ?? 0}
        onIndexChange={setViewer}
        alt={alt}
        title={title}
      />
    </>
  );
}
