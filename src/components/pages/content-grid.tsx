/*
 * About Us (profile card), imported from 21st.dev.
 * Author: clevision ("by Shadcn Studio"; Shadcn Studio's own licence was not read).
 * Source: https://21st.dev/@clevision/components/shadcn-studio-about-us-page-29
 * (demo id 46693, component id 26876), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 46693).
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the listing.
 * Unedited reference copy: docs/21st-dev/vendor/shadcn-studio-about-us-page-29-clevision.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * The file name is the landing file plan 11 fixed for the About page (B7-1);
 * the owner's pick 35 is this profile card, so the file holds it.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 7, package B7-1, pick 35):
 *   - layout kept: the author's two-column grid (`240px 1fr` from `md`,
 *     `334px 1fr` from `lg`), a profile card on the left (round mark, name,
 *     place with a map pin, then a list of facts) and a second card on the right;
 *   - the pricing card is removed (owner); its slot is a plain content card
 *     that the page fills with true statements only;
 *   - no invented content: no photo, rating, "verified since", hours or jobs
 *     counts, availability badge, logos or quotes; the mark is OUTLYY's own
 *     lettermark, decorative; every fact is passed in by the page from
 *     configured values;
 *   - the author's stats `<dl>` put `<dd>` before `<dt>`; here each pair is
 *     `<dt>` then `<dd>`;
 *   - motion removed, all of it: the scroll-linked rotation, the 700ms 3D
 *     flip (and with it the `role="button"` card whose back face stayed in
 *     the accessibility tree), the infinite `ping` on the badge, the CTA's
 *     300ms padding slide. The component needs no client code;
 *   - the author's eyebrow ("// How it works", italic) is dropped (kicker
 *     rule); the page gives the H1;
 *   - the local Card, Badge, Separator and Avatar primitives replaced by
 *     OUTLYY tokens (paper card, ink-200 border, `--radius-tile`), no `dark:`
 *     classes, no `.dark` back face.
 */

import type { ReactNode } from "react";
import { MapPin } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AboutFact {
  label: string;
  value: ReactNode;
}

export interface AboutProfile {
  name: string;
  location: string;
  /** One sentence under the name, when there is one (the entity line). */
  summary?: string;
  /** Label and value pairs; values come from configured company details only. */
  facts: readonly AboutFact[];
}

const CARD = "rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-6";

/**
 * "2026-09-23" -> "23 Sep 2026", without locale data (ICU spells September "Sept" in en-GB).
 * One definition, in `commerce/sister-reviews.tsx` next to the dated sister-company line;
 * re-exported here for the About page.
 */
export { exportDateLabel } from "@/components/commerce/sister-reviews";

export function AboutProfileCard({ profile, className }: { profile: AboutProfile; className?: string }) {
  return (
    <section aria-labelledby="about-profile-name" className={cn(CARD, "flex flex-col gap-5", className)}>
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-24 items-center justify-center rounded-full border border-ink-200 bg-shell p-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- small static SVG mark, decorative */}
          <img src="/brand/outlyy-lettermark.svg" alt="" width={72} height={64} className="size-full object-contain" />
        </span>
        <div>
          <h2 id="about-profile-name" className="text-2xl">
            {profile.name}
          </h2>
          <p className="mt-1 flex items-center justify-center gap-1 text-base font-medium text-ink-700">
            <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
            {profile.location}
          </p>
        </div>
      </div>

      {profile.summary && <p className="text-sm leading-relaxed text-ink-700">{profile.summary}</p>}

      {profile.facts.length > 0 && (
        <dl className="divide-y divide-ink-200 border-t border-ink-200 text-sm">
          {profile.facts.map((fact) => (
            <div key={fact.label} className="py-3 last:pb-0">
              <dt className="text-ink-600">{fact.label}</dt>
              <dd className="mt-0.5 font-semibold text-ink-900">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/**
 * The About page body: the profile card beside one content card. `children`
 * fill the content card (the author's pricing card slot).
 */
export function ContentGrid({
  profile,
  children,
  className,
}: {
  profile: AboutProfile;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-1 gap-6 md:grid-cols-[240px_1fr] lg:grid-cols-[334px_1fr]", className)}>
      <AboutProfileCard profile={profile} className="self-start" />
      <div className={cn(CARD, "space-y-8")}>{children}</div>
    </div>
  );
}
