/**
 * Where focus goes after a cart line is removed (plan 10, lead integration
 * after wave 2B). The removed line's Remove button leaves the page, and focus
 * must not drop to <body>: it moves to the next line's Remove button in the
 * order the cart shows them (by date, then time), else the previous line's,
 * else, when the cart is now empty, to the cart heading (`null` here).
 */
export function focusAfterRemoval(shownOrder: readonly string[], removedId: string): string | null {
  const at = shownOrder.indexOf(removedId);
  if (at === -1) return null;
  return shownOrder[at + 1] ?? shownOrder[at - 1] ?? null;
}

/** The Remove button's id for a cart line, so focus can be placed on it. */
export function removeButtonId(itemId: string): string {
  return `cart-remove-${itemId}`;
}

/** The cart page heading, the last place focus can go. */
export const CART_HEADING_ID = "cart-title";
