import { Breadcrumbs } from "@/components/ui/primitives";
import { CART_HEADING_ID } from "@/lib/cart-focus";
import { CartClient } from "./cart-client";

/**
 * /cart — server shell (frontend review 140, package B4-2; FR-49, deferred
 * here by doc 07 R-11). The page heading is in the first HTML, before the
 * cart in local storage is read; everything that reads the cart is in
 * `cart-client.tsx`. Metadata stays in layout.tsx.
 *
 * The phone action bar's height (`--sticky-bar-h`, 0 when no bar) is already
 * added to the body's bottom padding in globals.css (Batch 5, review L S-2),
 * so this page keeps only its own 2rem; adding the bar here too doubled the gap.
 */
export default function CartPage() {
  return (
    <div className="container-page py-6 pb-8 lg:pb-16">
      <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Your trip" }]} className="mb-3" />
      {/* tabIndex -1: focus lands here when the last line is removed. */}
      <h1 id={CART_HEADING_ID} tabIndex={-1} className="text-[1.75rem] sm:text-3xl">Your Dubai trip</h1>
      <p className="mt-1.5 text-[0.95rem] text-ink-600">Review your experiences day by day.</p>
      <CartClient />
    </div>
  );
}
