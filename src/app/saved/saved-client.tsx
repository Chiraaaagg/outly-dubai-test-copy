"use client";

import { useEffect, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Heart } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { ActivityCard } from "@/components/commerce/activity-card";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { Button, ButtonLink } from "@/components/ui/button";
import { CopyLinkButton } from "@/components/ui/copy-link-button";
import { EmptyState, SkeletonGrid } from "@/components/ui/primitives";
import { useCatalog } from "@/lib/catalog/client";
import { notYetSaved, parseSharedItems, resolveSharedList, SHARED_ITEMS_PARAM, sharedListUrl } from "@/lib/saved-share";
import type { Activity } from "@/lib/types";

/**
 * The saved list (PRD §5.10; frontend review 140, Batch 7, package B7-3;
 * preview spec P23; owner decision D-14).
 *
 * The list lives in this browser (localStorage, no server copy, no sync:
 * backend item B-20), so the page is public and says so: "Saved on this
 * device." The share link is the point of this feature: Persona A shares a
 * shortlist with whoever decides with him, so "Share this list" (owner pick
 * 31, the Copy Button) puts the listing slugs in the link (`/saved?items=…`)
 * and whoever opens it sees that shortlist, checked against the catalogue,
 * with "Save these to my list".
 *
 * Not here, by plan: a total (two currencies, one adult each: misleading), a
 * price-drop or availability promise (nothing sends one), "Often saved
 * alongside these" (no saving data backs it).
 *
 * Unsaving from this list offers Undo (the undo pill, pick 8): the card's
 * `undoOnUnsave` puts the listing back in its old place.
 */
/** The saved list's heading, the last place focus can go after an unsave. */
const SAVED_HEADING_ID = "saved-title";

export function SavedClient() {
  const { wishlist, hydrated, toast, toggleWishlist } = useApp();
  const { activities, unavailable, settled } = useCatalog();
  const params = useSearchParams();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);

  const sharedSlugs = useMemo(() => parseSharedItems(params.get(SHARED_ITEMS_PARAM)), [params]);
  const activityBySlug = (slug: string) => activities.find((a) => a.slug === slug);
  const saved = wishlist.map(activityBySlug).filter((a): a is Activity => Boolean(a));
  const shared = resolveSharedList(sharedSlugs, activities);
  // A shared link whose listings are all on this device already (the sender's own link) opens the own list.
  const toSave = hydrated ? notYetSaved(shared.map((a) => a.slug), wishlist) : [];
  const sharedView = toSave.length > 0;

  useEffect(() => {
    if (!sharedView && focusHeading.current) {
      focusHeading.current = false;
      headingRef.current?.focus();
    }
  }, [sharedView]);

  const saveShared = () => {
    for (const slug of toSave) toggleWishlist(slug);
    const n = toSave.length;
    toast({ tone: "success", title: `Saved ${n} ${n === 1 ? "experience" : "experiences"} on this device` });
    focusHeading.current = true;
    router.replace("/saved", { scroll: false });
  };

  const heading = (text: string) => (
    // tabIndex -1: focus lands here after "Save these to my list" and when the last saved card is unsaved.
    <h1 id={SAVED_HEADING_ID} ref={headingRef} tabIndex={-1} className="text-[1.75rem] sm:text-3xl">
      {text}
    </h1>
  );

  // Production starts with no catalogue (never the fixtures): keep the skeleton until the fetch settles (review 123b R3).
  const waiting = !settled && activities.length === 0 && (wishlist.length > 0 || sharedSlugs.length > 0);
  if (!hydrated || waiting) {
    return (
      <>
        {heading("Saved")}
        <div className="mt-6">
          <SkeletonGrid count={3} />
        </div>
      </>
    );
  }

  if (sharedView) {
    return (
      <>
        {heading("Shared shortlist")}
        <div role="note" className="mt-4 max-w-2xl rounded-[var(--radius-card)] border border-ink-200 bg-shell p-4 sm:p-5">
          <p className="text-base text-ink-800">
            <strong className="font-semibold text-ink-900">A shortlist someone shared with you.</strong> These are not on
            your device yet.
          </p>
          <Button type="button" variant="secondary" block className="mt-3 sm:w-auto" onClick={saveShared}>
            Save these to my list
          </Button>
        </div>

        <h2 className="sr-only">Experiences in this shortlist</h2>
        <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {shared.map((a, i) => (
            <ActivityCard key={a.slug} activity={a} position={i + 1} source="shared_list" />
          ))}
        </div>
      </>
    );
  }

  const listUnavailable = unavailable && (wishlist.length > 0 || sharedSlugs.length > 0);

  return (
    <>
      {heading("Saved")}

      {listUnavailable ? (
        // Production, catalogue fetch failed: the saved list is kept; never sample listings in its place.
        <EmptyState
          illustration="saved"
          icon={<Heart className="h-6 w-6" />}
          headingAs="h2"
          title="We couldn't load activities right now"
          body="Your saved list is still here. Please try again in a moment."
          action={<Button onClick={() => window.location.reload()}>Try again</Button>}
          className="sm:[&_img]:max-w-[200px]"
        />
      ) : saved.length === 0 ? (
        <EmptyState
          illustration="saved"
          icon={<Heart className="h-6 w-6" />}
          headingAs="h2"
          title="Nothing saved yet."
          body="Tap the heart on any experience to keep it here."
          action={<ButtonLink href="/search">Browse experiences</ButtonLink>}
          className="sm:[&_img]:max-w-[200px]"
        />
      ) : (
        <>
          <p className="mt-1 text-base text-ink-700">Saved on this device.</p>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <WhatsAppButton
              label="Ask for prices on these"
              block
              className="sm:w-auto"
              context={{
                intent: "group",
                question: `Please price these for my group: ${saved.map((a) => a.title).join(" / ")}`,
                placement: "wishlist",
              }}
            />
            <CopyLinkButton
              label="Share this list"
              shareTitle="My Dubai shortlist"
              content={() => sharedListUrl(window.location.origin, saved.map((a) => a.slug))}
              announce={false}
              onCopied={() => toast({ tone: "success", title: "Link copied" })}
              block
              className="sm:w-auto"
            />
          </div>

          <h2 className="sr-only">Your saved experiences</h2>
          {/* After an unsave, focus moves to the next card's heart, else the previous, else the heading. */}
          <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3" data-unsave-list="" data-unsave-heading={SAVED_HEADING_ID}>
            {saved.map((a, i) => (
              <ActivityCard
                key={a.slug}
                activity={a}
                position={i + 1}
                source="wishlist"
                undoOnUnsave
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}
