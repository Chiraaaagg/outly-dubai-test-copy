import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Public saved list (plan 11, package B7-3; preview spec P23; owner decision
 * D-14). Client page with no render harness: the copy and wiring are pinned on
 * the source, comments removed and whitespace collapsed.
 */
const root = process.cwd();
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\{"\s*"\}/g, " ")
    .replace(/\s+/g, " ");

const page = read("src/app/saved/page.tsx");
const client = read("src/app/saved/saved-client.tsx");

describe("/saved is public and not indexed", () => {
  it("has no sign-in gate", () => {
    for (const src of [page, client]) {
      expect(src).not.toMatch(/requireCustomer|getCustomerSession|\/login/);
    }
  });

  it("is noindex, nofollow", () => {
    expect(page).toContain("robots: { index: false, follow: false }");
    expect(page).toContain('title: "Saved"');
  });

  it("reads the shared link inside Suspense (useSearchParams)", () => {
    expect(page).toMatch(/<Suspense[\s\S]*<SavedClient \/>[\s\S]*<\/Suspense>/);
    expect(client).toContain("useSearchParams()");
  });
});

describe("own list (P23)", () => {
  it("is headed Saved and says where the list lives", () => {
    expect(client).toContain('heading("Saved")');
    expect(client).toContain("Saved on this device.");
  });

  it("offers Share this list on the Copy Button and Ask for prices on these", () => {
    expect(client).toContain('<CopyLinkButton label="Share this list"');
    expect(client).toContain('label="Ask for prices on these"');
  });

  it("toasts only on a copy that worked", () => {
    expect(client).toContain('onCopied={() => toast({ tone: "success", title: "Link copied" })}');
    expect(client).toContain("announce={false}");
    expect(client.match(/title: "Link copied"/g)).toHaveLength(1);
  });

  it("shares slugs only, through the shared-link helper", () => {
    expect(client).toContain("sharedListUrl(window.location.origin, saved.map((a) => a.slug))");
    expect(client).not.toContain("?list=");
  });

  it("shows no total, price alert or co-saving claim", () => {
    expect(client).not.toMatch(/<Amount|addMoney|\btotal\b/);
    expect(client).not.toMatch(/price drops|availability gets tight|tell you if/i);
    expect(client).not.toMatch(/Often saved alongside|You might also like|wishlist_suggestions/);
  });

  it("phone layout: the two actions full width under the heading, side by side from sm", () => {
    expect(client).toContain('className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"');
    expect(client.match(/block className="sm:w-auto"/g)).toHaveLength(2);
  });

  it("empty state: one sentence, illustration at most 200px, Browse experiences", () => {
    expect(client).toContain('title="Nothing saved yet."');
    expect(client).toContain('body="Tap the heart on any experience to keep it here."');
    expect(client).toContain('<ButtonLink href="/search">Browse experiences</ButtonLink>');
    expect(client).toContain('className="sm:[&_img]:max-w-[200px]"');
  });
});

describe("shared-link state (P23)", () => {
  it("shows the banner and Save these to my list", () => {
    expect(client).toContain("A shortlist someone shared with you.");
    expect(client).toContain("These are not on your device yet.");
    expect(client).toContain("Save these to my list");
    expect(client).toContain('role="note"');
  });

  it("reads the link through the helper and checks it against the catalogue", () => {
    expect(client).toContain("parseSharedItems(params.get(SHARED_ITEMS_PARAM))");
    expect(client).toContain("resolveSharedList(sharedSlugs, activities)");
  });

  it("saves only the listings not yet on this device, confirms, then shows the own list", () => {
    expect(client).toContain("for (const slug of toSave) toggleWishlist(slug);");
    expect(client).toContain('router.replace("/saved", { scroll: false });');
  });

  it("shared cards do not offer Undo (the hearts are the visitor's own)", () => {
    expect(client).toContain('<ActivityCard key={a.slug} activity={a} position={i + 1} source="shared_list" />');
  });
});

describe("routes into /saved", () => {
  it("the header heart links to /saved", () => {
    const header = read("src/components/layout/header.tsx");
    expect(header).toMatch(/<Link href="\/saved" className="relative flex h-11 w-11/);
  });

  it("/account/saved redirects to /saved", () => {
    const old = read("src/app/account/saved/page.tsx");
    expect(old).toContain('redirect("/saved")');
    expect(old).not.toContain('"use client"');
  });
});
