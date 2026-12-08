import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandedTile, Scene, photoKeyFor, sceneSourceFor, sceneSurfaceFor } from "@/components/ui/scene";
import { IMAGE_MANIFEST, SCENE_PHOTOS } from "@/lib/images/manifest";

/**
 * Scene photo policy (frontend review 140, FR-25; build plan 11, B5-0):
 * operator photo first, no stock under a product's name, no closest-match
 * photo, no cartoon scene, a missing photo is the branded tile. Synthetic
 * refs; real manifest keys only where the rule reads the manifest.
 */

const OPERATOR = "https://cdn.example.test/operator/synthetic-safari.jpg";
const editorialCategory = Object.entries(IMAGE_MANIFEST).find(([k, s]) => k.startsWith("category:") && s.photos.length > 0 && !s.manual);
const manualScene = Object.entries(SCENE_PHOTOS).find(([, s]) => s.manual)?.[0];
const ILLUSTRATION = /viewBox="0 0 400 260"/;

const render = (props: Parameters<typeof Scene>[0]) => renderToStaticMarkup(h(Scene, props));

describe("surface read from the source", () => {
  it("listing and package refs are products; the rest are editorial", () => {
    expect(sceneSurfaceFor("img:activity:synthetic-safari:0")).toBe("product");
    expect(sceneSurfaceFor("img:combo:synthetic-pair:0")).toBe("product");
    expect(sceneSurfaceFor("img:category:synthetic:0")).toBe("editorial");
    expect(sceneSurfaceFor("img:collection:synthetic:0")).toBe("editorial");
    expect(sceneSurfaceFor("dune-sunset")).toBe("editorial");
  });
});

describe("what a frame shows", () => {
  it("an operator photo shows on every surface", () => {
    expect(sceneSourceFor(OPERATOR)).toEqual({ type: "operator", url: OPERATOR });
    expect(sceneSourceFor(OPERATOR, "product").type).toBe("operator");
    const html = render({ src: OPERATOR, alt: "Synthetic safari" });
    expect(html).toContain(`src="${OPERATOR}"`);
    expect(html).toContain('alt="Synthetic safari"');
  });

  it("a product with no operator photo is the branded tile, never stock", () => {
    for (const src of ["img:activity:synthetic-safari:0", "img:combo:synthetic-pair:0", "dune-sunset"]) {
      expect(sceneSourceFor(src, "product"), src).toEqual({ type: "tile" });
    }
    const html = render({ src: "img:activity:synthetic-safari:0", alt: "Synthetic desert safari" });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("pexels");
    expect(html).not.toContain("/api/images/");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Synthetic desert safari"');
    expect(html).toContain("bg-shell");
  });

  it("an editorial ref with a curated photo shows it", () => {
    expect(editorialCategory).toBeDefined();
    const [key] = editorialCategory!;
    const src = `img:${key}:0`;
    const source = sceneSourceFor(src);
    expect(source.type).toBe("stock");
    expect(render({ src, alt: "" })).toContain("images.pexels.com");
  });

  it("a closest-match photo is never shown", () => {
    expect(manualScene).toBeDefined();
    expect(sceneSourceFor(manualScene!)).toEqual({ type: "tile" });
    expect(render({ src: manualScene!, alt: "" })).not.toContain("<img");
  });

  it("an unknown key is the branded tile, never the illustrated scene", () => {
    const html = render({ src: "no-such-scene", alt: "Synthetic listing" });
    expect(html).not.toMatch(ILLUSTRATION);
    expect(html).toContain('aria-label="Synthetic listing"');
  });

  it("the caller can name the tile and override the surface", () => {
    const html = render({ src: "img:activity:synthetic-safari:0", alt: "", label: "Synthetic desert safari" });
    expect(html).toContain("Synthetic desert safari");
    expect(sceneSourceFor("dune-sunset", "editorial").type).toBe("stock");
  });

  it("an editorial ref with no manifest entry goes to the image route, products never do", () => {
    expect(sceneSourceFor("img:collection:synthetic-new:0")).toEqual({ type: "search", base: "/api/images/collection/synthetic-new/0" });
    expect(sceneSourceFor("img:activity:synthetic-new:0").type).toBe("tile");
  });
});

describe("branded tile", () => {
  it("without a name it is hidden from assistive tech and still shows the mark", () => {
    const html = renderToStaticMarkup(h(BrandedTile, {}));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
    expect(html).toContain('viewBox="0 0 64 64"');
  });

  it("never animates", () => {
    expect(renderToStaticMarkup(h(BrandedTile, { label: "Synthetic" }))).not.toMatch(/animate-|transition/);
  });
});

describe("one photo once per page", () => {
  it("two sources that resolve to the same photo share a key; tiles have none", () => {
    expect(photoKeyFor("dune-sunset")).toBe(photoKeyFor("img:scene:dune-sunset:0"));
    expect(photoKeyFor("dune-sunset")).toMatch(/^pexels:\d+$/);
    expect(photoKeyFor(OPERATOR)).toBe(OPERATOR);
    expect(photoKeyFor("img:activity:synthetic-safari:0")).toBeNull();
  });
});

describe("branded tile under a heading", () => {
  it("with scrim it darkens like a photo and leaves the name to the caller's heading", () => {
    const html = render({ src: "img:combo:synthetic-pair:0", alt: "Synthetic pair", scrim: true });
    expect(html).toContain("rgba(20,16,31,0.72)");
    expect(html).toContain('aria-label="Synthetic pair"');
    expect(html).not.toMatch(/line-clamp-3[^>]*>Synthetic pair</);
  });
});
