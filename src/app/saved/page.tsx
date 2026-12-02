import type { Metadata } from "next";
import { Suspense } from "react";
import { SkeletonGrid } from "@/components/ui/primitives";
import { SavedClient } from "./saved-client";

/**
 * SAVED (frontend review 140, Batch 7, package B7-3; preview spec P23; owner
 * decision D-14: public and shareable).
 *
 * Public, no sign-in: the list lives in this browser (localStorage), so a
 * guest who taps the header heart lands on their list, never on a sign-in
 * wall. Not indexed: the page is different for every visitor and a shared
 * link carries someone's shortlist. `/account/saved` redirects here.
 */
export const metadata: Metadata = {
  title: "Saved",
  description: "Experiences saved on this device, and shortlists shared with you.",
  robots: { index: false, follow: false },
};

export default function SavedPage() {
  return (
    <div className="container-page py-6 pb-20">
      {/* The shared-link state is read from the address on the client (useSearchParams). */}
      <Suspense
        fallback={
          <>
            <h1 className="text-[1.75rem] sm:text-3xl">Saved</h1>
            <div className="mt-6">
              <SkeletonGrid count={3} />
            </div>
          </>
        }
      >
        <SavedClient />
      </Suspense>
    </div>
  );
}
