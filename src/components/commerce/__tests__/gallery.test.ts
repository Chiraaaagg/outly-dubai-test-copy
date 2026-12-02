import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Gallery, TILE_FOCUS_CLASS, mosaicTileCount } from "../gallery";

/**
 * The product gallery (frontend review 140, package B3-2, FR-25, FR-36): each
 * photo once, "1 of 6" position, every photo a button that opens the viewer
 * in the shared Sheet, no dialog of its own. Static render and source checks.
 * Synthetic photo URLs only.
 */

const source = readFileSync(join(process.cwd(), "src/components/commerce/gallery.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const count = (html: string, needle: string) => html.split(needle).length - 1;
const url = (name: string) => `https://photos.example.test/${name}.jpg`;

const render = (images: Parameters<typeof Gallery>[0]["images"]) =>
  renderToStaticMarkup(h(Gallery, { images, alt: "Synthetic frame" }));

describe("mosaicTileCount", () => {
  it("fills the mosaic with what there is, never with repeats", () => {
    expect(mosaicTileCount(1)).toBe(0);
    expect(mosaicTileCount(2)).toBe(1);
    expect(mosaicTileCount(3)).toBe(2);
    expect(mosaicTileCount(4)).toBe(2);
    expect(mosaicTileCount(5)).toBe(4);
    expect(mosaicTileCount(9)).toBe(4);
  });
});

describe("Gallery", () => {
  it("one photo is shown once per layout, never repeated to fill tiles", () => {
    const html = render([url("a")]);
    // Once in the phone rail, once in the desktop mosaic.
    expect(count(html, `src="${url("a")}"`)).toBe(2);
    expect(html).not.toContain("View all");
    expect(html).not.toMatch(/\d of \d<\/p>/);
  });

  it("a repeated image in the record is shown once", () => {
    const html = render([url("a"), url("b"), url("a")]);
    expect(count(html, `src="${url("a")}"`)).toBe(2);
    expect(html).toContain("View all 2");
  });

  it("position reads 1 of 3, not 1 / 3", () => {
    const html = render([url("a"), url("b"), url("c")]);
    expect(html).toMatch(/>1 of 3<\/p>/);
    expect(html).not.toMatch(/\d \/ \d/);
  });

  it("every photo is a button that names what it opens; the phone rail holds focusable photos", () => {
    const html = render([url("a"), url("b"), url("c")]);
    // Three in the rail, three in the mosaic (first photo and two tiles).
    expect(count(html, ", open photo ")).toBe(6);
    expect(html).toContain(", open photo 3 of 3");
    expect(html).toMatch(/role="group" aria-label="Synthetic frame, photos"/);
    expect(html).toMatch(/<button type="button" class="[^"]*rail-item/);
  });

  it("photo tiles show the keyboard focus on any photo", () => {
    expect(TILE_FOCUS_CLASS).toContain("focus-visible:outline-3");
    expect(code.match(/TILE_FOCUS_CLASS/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it("no caption today; Illustrative photo only where the record marks it", () => {
    expect(render([url("a"), url("b")])).not.toContain("Illustrative photo");
    const html = render([{ src: url("a"), kind: "illustrative" }, { src: url("b"), kind: "operator" }]);
    expect(html).toContain("Illustrative photo");
    // The operator's photo comes first: it is the priority (eager) image.
    expect(html.indexOf(url("b"))).toBeLessThan(html.indexOf(url("a")));
  });

});

describe("no usable photo: one branded tile (B3-4, Batch 3 review S3)", () => {
  const refs = ["img:activity:synthetic-frame:0", "img:activity:synthetic-frame:1", "img:activity:synthetic-frame:2"];

  it("no photo at all: one decorative tile with the listing name, no photo, no button, no counter", () => {
    for (const images of [[], [" ", ""]]) {
      const html = renderToStaticMarkup(h(Gallery, { images, alt: "Synthetic frame", name: "Synthetic Frame Tickets" }));
      expect(count(html, 'data-gallery="branded"')).toBe(1);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain("Synthetic Frame Tickets");
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<button");
      expect(html).not.toContain("View all");
      expect(html).not.toMatch(/\d of \d/);
    }
  });

  it("the tile falls back to the alt text when no name is given", () => {
    expect(render([])).toContain("Synthetic frame");
  });

  it("catalogue refs only (a curated gallery) keep the gallery: no guess from the URL's shape", () => {
    const html = render(refs);
    expect(html).not.toContain('data-gallery="branded"');
    expect(html).toContain("<button");
  });

  it("remote and catalogue photos together keep the gallery", () => {
    const html = render([url("a"), refs[0]]);
    expect(html).not.toContain('data-gallery="branded"');
    expect(html).toContain(`src="${url("a")}"`);
  });

  it("source: no operator-photo guess decides the tile", () => {
    expect(code).not.toContain("isOperatorPhoto");
    // The branded tile is decided only by whether a usable photo exists (the first one, `lead`).
    expect(code).toContain("const [lead] = photos;");
    expect(code).toContain("if (!lead) return <BrandedTile");
  });
});

describe("Gallery viewer wiring (FR-36)", () => {
  it("has no dialog of its own; the viewer is the shared Sheet", () => {
    expect(code).not.toMatch(/role="dialog"|aria-modal/);
    expect(code).toMatch(/<GalleryViewer/);
    expect(code).toMatch(/from "\.\/gallery-viewer"/);
    expect(render([url("a"), url("b")])).not.toContain('role="dialog"');
  });

  it("focuses the tile before opening, so focus returns to it on close", () => {
    expect(code).toMatch(/e\.currentTarget\.focus\(\);\s*setViewer\(i\)/);
  });

  it("no padding with repeats and no slash counter left in the source", () => {
    expect(code).not.toMatch(/\[\.\.\.images, \.\.\.images/);
    expect(code).not.toMatch(/\{index \+ 1\} \/ \{/);
  });
});
