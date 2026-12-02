"use client";

/*
 * Photo viewer, imported from 21st.dev.
 * Author: ibrandify. Source:
 * https://21st.dev/@ibrandify/components/thumbnail-image-viewer (demo id
 * 37501 "Default", component id 20985), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 37501).
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the
 * listing (the get_component result carries no licence field; lead gate 2.0).
 * Unedited reference copy:
 * docs/21st-dev/vendor/thumbnail-image-viewer-ibrandify.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md
 * section 8.4. Frontend review 140, Batch 3, package B3-2, owner pick 20.
 *
 * Kept from the author: one large photo over a row of thumbnails; the
 * thumbnails as a `tablist` of `tab`s with `aria-selected`, `aria-controls`
 * and a roving `tabIndex`, Arrow keys (wrapping), Home and End moving both
 * the photo and the focus; the photo as the `tabpanel` labelled by its tab;
 * Previous and Next buttons over the photo's bottom-right corner, disabled
 * with fewer than two photos; a caption row under the photo with the
 * position on the right; wrap-around stepping.
 *
 * Adaptations for OUTLYY (build plan 11, B3-2; preview spec "Photos", FR-25,
 * FR-36):
 *   - Shown inside the shared `Sheet` (`variant="dialog"`, F-1), so the
 *     viewer has no dialog of its own: one overlay system, focus trapped,
 *     the page behind `inert`, Escape and the 44px Close, focus back to the
 *     tile that opened it.
 *   - Photos as props (`GalleryPhoto`: `src`, optional `kind` and `caption`)
 *     drawn through OUTLYY's `Scene` (sized `<img>`, srcset, lazy loading)
 *     instead of the author's bare `<img>` and generated SVG samples.
 *   - Captions only from the photo record: its own `caption`, and
 *     "Illustrative photo" where the record marks it illustrative. Photos
 *     the record marks as the operator's come first. No field marks either
 *     today (B-18), so today no caption is printed and the order is kept.
 *   - Position as "1 of 6" (the author's zero-padded "01 / 04" mono badge
 *     dropped); thumbnails named "Photo 2" (plus the caption) because there
 *     are no titles to name them by.
 *   - Announcements: the author's `aria-live` caption row spoke on every
 *     change, twice with the tab's own name. Here a separate polite live
 *     line speaks only when the photo changes without the focus moving to
 *     its tab (Previous, Next, a swipe, the arrow keys elsewhere in the
 *     viewer).
 *   - Arrow keys work anywhere in the viewer, not only on the thumbnails.
 *     Swipe left or right on the photo steps on touch screens (the Sheet's
 *     own swipe to dismiss is off on the dialog).
 *   - Previous and Next are 44px (the author's 32px), named "Previous photo"
 *     and "Next photo"; the selected thumbnail is marked with an ink-900
 *     ring, not by opacity alone; 44px minimum thumbnails.
 *   - Motion: the author's 300ms `transition-all` on the photo and the
 *     `hover:scale-105 active:scale-95` on the arrows removed; only colour
 *     and the thumbnails' opacity change, under `motion-safe:`.
 *   - The header kicker "Collected / Vol. 01", title, subtitle, location
 *     badge, "Photograph / credit" line and footer copy dropped (the Sheet
 *     carries the title); `state` / `onStateChange` / `onAction` / `seeking`
 *     demo plumbing replaced by `index` and `onIndexChange`; shadcn tokens
 *     mapped to OUTLYY tokens; no `dark:` classes.
 */

import { useId, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Sheet } from "@/components/ui/sheet";
import { Scene } from "@/components/ui/scene";
import { cn } from "@/lib/utils";

// --- photo records ----------------------------------------------------------------

/** What the image record says the photo is. Absent means the record does not say (B-18). */
export type PhotoKind = "operator" | "illustrative";

export interface GalleryPhoto {
  src: string;
  kind?: PhotoKind;
  /** A caption the record carries. Never written by the frontend. */
  caption?: string;
}

/** Gallery input: today's plain image refs, or a record that can say what the photo is. */
export type GalleryImageInput = string | GalleryPhoto;

/** Caption on a photo the record marks as illustrative (preview spec, "Photos"). */
export const ILLUSTRATIVE_CAPTION = "Illustrative photo";

const KIND_ORDER: Record<PhotoKind | "unknown", number> = { operator: 0, unknown: 1, illustrative: 2 };

/**
 * Normalises the gallery input: blank entries dropped, each photo once (no
 * photo repeated to fill a tile), the operator's photos first, illustrative
 * ones last, otherwise the record's order.
 */
export function toGalleryPhotos(images: readonly GalleryImageInput[]): GalleryPhoto[] {
  const seen = new Set<string>();
  const photos: GalleryPhoto[] = [];
  for (const image of images) {
    const photo: GalleryPhoto = typeof image === "string" ? { src: image } : image;
    const src = photo.src?.trim();
    if (!src || seen.has(src)) continue;
    seen.add(src);
    photos.push({ ...photo, src });
  }
  return photos
    .map((photo, i) => ({ photo, i }))
    .sort((a, b) => KIND_ORDER[a.photo.kind ?? "unknown"] - KIND_ORDER[b.photo.kind ?? "unknown"] || a.i - b.i)
    .map(({ photo }) => photo);
}

/** The caption a photo carries, or null. Only from the record (B-18). */
export function photoCaption(photo: GalleryPhoto): string | null {
  const parts = [photo.caption?.trim() || null, photo.kind === "illustrative" ? ILLUSTRATIVE_CAPTION : null].filter(
    (p): p is string => !!p,
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** "1 of 6". */
export function photoStatus(index: number, count: number): string {
  return `${index + 1} of ${count}`;
}

/** The alt text of a photo: the listing's alt on the first, numbered after it. */
export function photoAlt(alt: string, index: number): string {
  return index === 0 ? alt : `${alt}, photo ${index + 1}`;
}

/** Steps `delta` photos with wrap-around. */
export function stepIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/** The photo a key moves to, or null when the key does nothing. Home and End only on the thumbnails. */
export function viewerKeyTarget(key: string, index: number, count: number, withHomeEnd = false): number | null {
  if (count < 2) return null;
  if (key === "ArrowRight") return stepIndex(index, 1, count);
  if (key === "ArrowLeft") return stepIndex(index, -1, count);
  if (withHomeEnd && key === "Home") return 0;
  if (withHomeEnd && key === "End") return count - 1;
  return null;
}

/** Minimum horizontal travel, in CSS pixels, for a swipe to step. */
export const SWIPE_MIN_PX = 40;

/** A swipe's step: +1 (swiped left, next), -1 (swiped right, previous) or 0 (too short, or mostly vertical). */
export function swipeStep(dx: number, dy: number, min: number = SWIPE_MIN_PX): -1 | 0 | 1 {
  if (Math.abs(dx) < min || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

// --- body (the adapted viewer) ------------------------------------------------------

const NAV_BUTTON_CLASS =
  "flex size-11 items-center justify-center rounded-full border border-ink-200 bg-paper text-ink-900 shadow-[var(--shadow-lift)] transition-colors hover:bg-shell disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800";

/** The viewer without its dialog: exported so the markup can be tested without a portal. */
export function GalleryViewerBody({
  photos,
  index,
  onIndexChange,
  alt,
}: {
  photos: readonly GalleryPhoto[];
  index: number;
  onIndexChange: (index: number) => void;
  alt: string;
}) {
  const uid = useId();
  const tabsRef = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const count = photos.length;
  const active = count > 0 ? Math.min(Math.max(0, index), count - 1) : 0;
  const current = photos[active];
  const caption = current ? photoCaption(current) : null;
  const tabId = (i: number) => `${uid}-tab-${i}`;
  const panelId = `${uid}-panel`;

  /** Moves to a photo. `announce` when the focus does not land on its tab, so the change is still heard. */
  const go = (next: number, announce: boolean) => {
    onIndexChange(next);
    if (announce) {
      const nextCaption = photos[next] ? photoCaption(photos[next]) : null;
      setAnnouncement(`Photo ${photoStatus(next, count)}${nextCaption ? `. ${nextCaption}` : ""}`);
    }
  };

  const onViewerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (tabsRef.current?.contains(e.target as Node)) return; // the thumbnails handle their own keys
    const next = viewerKeyTarget(e.key, active, count);
    if (next === null) return;
    e.preventDefault();
    go(next, true);
  };

  const onTabsKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = viewerKeyTarget(e.key, active, count, true);
    if (next === null) return;
    e.preventDefault();
    go(next, false);
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    touchStart.current = t ? { x: t.clientX, y: t.clientY } : null;
  };

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    const t = e.changedTouches[0];
    if (!start || !t || count < 2) return;
    const step = swipeStep(t.clientX - start.x, t.clientY - start.y);
    if (step !== 0) go(stepIndex(active, step, count), true);
  };

  if (!current) return null;

  return (
    <div onKeyDown={onViewerKeyDown}>
      {/* Main photo */}
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(active)}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        className="relative aspect-[4/3] touch-pan-y overflow-hidden rounded-[var(--radius-tile)] bg-ink-100 sm:aspect-[16/10]"
      >
        <Scene key={current.src} src={current.src} alt={photoAlt(alt, active)} priority />
        <div className="absolute bottom-3 right-3 flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous photo"
            disabled={count < 2}
            onClick={() => go(stepIndex(active, -1, count), true)}
            className={NAV_BUTTON_CLASS}
          >
            <ChevronLeft aria-hidden="true" className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label="Next photo"
            disabled={count < 2}
            onClick={() => go(stepIndex(active, 1, count), true)}
            className={NAV_BUTTON_CLASS}
          >
            <ChevronRight aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Caption and position */}
      <div className="my-3 flex items-start justify-between gap-4">
        <p className="min-w-0 text-sm text-ink-700">{caption}</p>
        <p className="shrink-0 text-sm font-bold text-ink-900 tnum">{photoStatus(active, count)}</p>
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      {/* Thumbnails */}
      {count > 1 ? (
        <div
          ref={tabsRef}
          role="tablist"
          aria-label="Choose a photo"
          onKeyDown={onTabsKeyDown}
          className="flex gap-2 overflow-x-auto p-1"
        >
          {photos.map((photo, i) => {
            const selected = i === active;
            const thumbCaption = photoCaption(photo);
            return (
              <button
                key={photo.src}
                type="button"
                id={tabId(i)}
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                aria-label={`Photo ${i + 1}${thumbCaption ? `, ${thumbCaption}` : ""}`}
                tabIndex={selected ? 0 : -1}
                data-autofocus={selected ? "" : undefined}
                onClick={() => go(i, false)}
                className={cn(
                  "relative h-14 min-w-11 w-20 shrink-0 overflow-hidden rounded-[var(--radius-control)] outline-none sm:h-16 sm:w-24",
                  "focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ink-800",
                  "motion-safe:transition-opacity",
                  selected ? "ring-2 ring-ink-900 ring-offset-2 ring-offset-paper" : "opacity-70 hover:opacity-100",
                )}
              >
                <Scene src={photo.src} alt="" />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// --- viewer (inside the shared Sheet) ---------------------------------------------------

export function GalleryViewer({
  open,
  onClose,
  photos,
  index,
  onIndexChange,
  alt,
  title = "Photos",
}: {
  open: boolean;
  onClose: () => void;
  photos: readonly GalleryPhoto[];
  index: number;
  onIndexChange: (index: number) => void;
  /** The listing's image alt; numbered for the photos after the first. */
  alt: string;
  /** The dialog's title. */
  title?: string;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title} variant="dialog" className="max-w-4xl">
      <GalleryViewerBody photos={photos} index={index} onIndexChange={onIndexChange} alt={alt} />
    </Sheet>
  );
}
