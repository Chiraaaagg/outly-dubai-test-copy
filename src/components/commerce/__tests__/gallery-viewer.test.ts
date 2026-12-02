import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  GalleryViewerBody,
  ILLUSTRATIVE_CAPTION,
  SWIPE_MIN_PX,
  photoAlt,
  photoCaption,
  photoStatus,
  stepIndex,
  swipeStep,
  toGalleryPhotos,
  viewerKeyTarget,
  type GalleryPhoto,
} from "../gallery-viewer";

/**
 * The photo viewer, adapted from the ibrandify Thumbnail image viewer
 * (21st.dev demo 37501; frontend review 140, package B3-2, owner pick 20).
 * The dialog is the shared Sheet, which renders through a portal a node
 * render does not mount, so the body is rendered on its own and the dialog
 * wiring is pinned from the source. Synthetic photo URLs only.
 */

const source = readFileSync(join(process.cwd(), "src/components/commerce/gallery-viewer.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const count = (html: string, needle: string) => html.split(needle).length - 1;
const url = (name: string) => `https://photos.example.test/${name}.jpg`;
const PHOTOS: GalleryPhoto[] = [{ src: url("a") }, { src: url("b") }, { src: url("c") }];

const body = (photos: GalleryPhoto[], index = 0) =>
  renderToStaticMarkup(h(GalleryViewerBody, { photos, index, onIndexChange: () => {}, alt: "Synthetic frame" }));

describe("toGalleryPhotos", () => {
  it("each photo once, blanks dropped, the record's order kept when nothing is marked", () => {
    expect(toGalleryPhotos([url("a"), url("b"), url("a"), " ", url("c")]).map((p) => p.src)).toEqual([
      url("a"),
      url("b"),
      url("c"),
    ]);
  });

  it("never pads a short gallery with repeats", () => {
    expect(toGalleryPhotos([url("a")])).toHaveLength(1);
    expect(toGalleryPhotos([])).toEqual([]);
  });

  it("the operator's photos first, illustrative ones last, stable otherwise", () => {
    const ordered = toGalleryPhotos([
      { src: url("stock"), kind: "illustrative" },
      url("plain-1"),
      { src: url("op-1"), kind: "operator" },
      url("plain-2"),
      { src: url("op-2"), kind: "operator" },
    ]);
    expect(ordered.map((p) => p.src)).toEqual([url("op-1"), url("op-2"), url("plain-1"), url("plain-2"), url("stock")]);
  });
});

describe("captions come only from the record (B-18)", () => {
  it("no mark, no caption", () => {
    expect(photoCaption({ src: url("a") })).toBeNull();
    expect(photoCaption({ src: url("a"), kind: "operator" })).toBeNull();
  });

  it("a photo marked illustrative reads Illustrative photo", () => {
    expect(ILLUSTRATIVE_CAPTION).toBe("Illustrative photo");
    expect(photoCaption({ src: url("a"), kind: "illustrative" })).toBe("Illustrative photo");
    expect(photoCaption({ src: url("a"), kind: "illustrative", caption: "Dune camp" })).toBe("Dune camp · Illustrative photo");
    expect(photoCaption({ src: url("a"), caption: "  " })).toBeNull();
  });
});

describe("position, steps, keys and swipes", () => {
  it("position reads 1 of 6", () => {
    expect(photoStatus(0, 6)).toBe("1 of 6");
    expect(photoStatus(5, 6)).toBe("6 of 6");
  });

  it("alt: the listing's on the first photo, numbered after it", () => {
    expect(photoAlt("Synthetic frame", 0)).toBe("Synthetic frame");
    expect(photoAlt("Synthetic frame", 2)).toBe("Synthetic frame, photo 3");
  });

  it("steps wrap around", () => {
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(0, 1, 0)).toBe(0);
  });

  it("arrows step anywhere; Home and End only on the thumbnails; nothing with one photo", () => {
    expect(viewerKeyTarget("ArrowRight", 0, 3)).toBe(1);
    expect(viewerKeyTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(viewerKeyTarget("Home", 2, 3)).toBeNull();
    expect(viewerKeyTarget("Home", 2, 3, true)).toBe(0);
    expect(viewerKeyTarget("End", 0, 3, true)).toBe(2);
    expect(viewerKeyTarget("Enter", 0, 3, true)).toBeNull();
    expect(viewerKeyTarget("ArrowRight", 0, 1)).toBeNull();
  });

  it("a swipe left is the next photo, right the previous; short or vertical swipes do nothing", () => {
    expect(swipeStep(-SWIPE_MIN_PX - 1, 5)).toBe(1);
    expect(swipeStep(SWIPE_MIN_PX + 1, 5)).toBe(-1);
    expect(swipeStep(-(SWIPE_MIN_PX - 1), 0)).toBe(0);
    expect(swipeStep(-60, 80)).toBe(0);
  });
});

describe("GalleryViewerBody markup", () => {
  it("thumbnails are a named tablist with one selected tab and one tab stop", () => {
    const html = body(PHOTOS, 1);
    expect(count(html, 'role="tablist"')).toBe(1);
    expect(html).toContain('aria-label="Choose a photo"');
    expect(count(html, 'role="tab"')).toBe(3);
    expect(count(html, 'aria-selected="true"')).toBe(1);
    expect(count(html, 'tabindex="0"')).toBe(1);
    expect(count(html, 'tabindex="-1"')).toBe(2);
    expect(html).toMatch(/aria-label="Photo 2"[^>]*tabindex="0"[^>]*data-autofocus=""/);
  });

  it("the photo is the tabpanel labelled by the selected tab", () => {
    const html = body(PHOTOS, 1);
    const selectedId = html.match(/id="([^"]+)" role="tab" aria-selected="true"/)?.[1];
    expect(selectedId).toBeTruthy();
    expect(html).toContain(`role="tabpanel" aria-labelledby="${selectedId}"`);
    expect(html).toContain('alt="Synthetic frame, photo 2"');
  });

  it("shows the position as 2 of 3, with a polite line for changes the focus does not follow", () => {
    const html = body(PHOTOS, 1);
    expect(html).toContain(">2 of 3<");
    expect(html).not.toContain(" / 3");
    expect(count(html, 'aria-live="polite"')).toBe(1);
  });

  it("Previous and Next are named 44px buttons", () => {
    const html = body(PHOTOS);
    expect(html).toMatch(/aria-label="Previous photo"[^>]*class="[^"]*size-11/);
    expect(html).toMatch(/aria-label="Next photo"[^>]*class="[^"]*size-11/);
  });

  it("no caption unless the record gives one; Illustrative photo where it is marked", () => {
    expect(body(PHOTOS)).not.toContain(ILLUSTRATIVE_CAPTION);
    const marked = body([{ src: url("a"), kind: "illustrative" }, { src: url("b") }]);
    expect(marked).toContain(`>${ILLUSTRATIVE_CAPTION}<`);
    expect(marked).toContain(`aria-label="Photo 1, ${ILLUSTRATIVE_CAPTION}"`);
  });

  it("one photo: no thumbnails, Previous and Next disabled", () => {
    const html = body([{ src: url("a") }]);
    expect(html).not.toContain('role="tablist"');
    expect(html).toMatch(/aria-label="Previous photo" disabled=""/);
    expect(html).toContain(">1 of 1<");
  });
});

describe("viewer wiring and motion (source)", () => {
  it("lives in the shared Sheet as a dialog and has no dialog role of its own", () => {
    expect(code).toMatch(/import \{ Sheet \} from "@\/components\/ui\/sheet"/);
    expect(code).toMatch(/<Sheet[^>]*variant="dialog"/);
    expect(code).not.toMatch(/role="dialog"|aria-modal/);
  });

  it("drops the author's scale press, transition-all and demo copy", () => {
    expect(code).not.toMatch(/scale-105|scale-95|transition-all|duration-300/);
    expect(code).not.toMatch(/Collected \/ Vol|Photograph \/|Studio Six|padStart/);
    expect(code).not.toMatch(/dark:/);
    expect(code).toMatch(/motion-safe:transition-opacity/);
  });
});
