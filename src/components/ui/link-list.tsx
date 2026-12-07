/**
 * LinkList: a plain list of links, one row each, with a chevron.
 *
 * Adapted from "Item Action List" by sean0205 (21st.dev demo id 28284,
 * component id 14671, https://21st.dev/@sean0205/components/item-action-list),
 * retrieved 2 Dec 2026 through the connected 21st.dev MCP. Licence: 21st.dev,
 * owner's Pro licence; no separate licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/item-action-list-sean0205.tsx.txt. Frontend review 140,
 * Batch 7, package B7-4, owner pick 34 (Help page, preview P24):
 *
 *  - Kept from the author: a vertical list of rows, each a title with an
 *    action at the end; the outline look (one border around the list).
 *  - Removed: the icon tiles (`ItemMedia`), the description line, the
 *    trailing buttons, the shadcn `Item` registry file and its packages
 *    (`@radix-ui/react-slot`, `class-variance-authority`, separator): no new
 *    dependency.
 *  - Changed: each row is one link (the whole row is the target) with a
 *    chevron in place of the button; rows are `li` in a `ul`, so screen
 *    readers announce the count; 48px rows (over the 44px minimum); OUTLYY
 *    tokens, divider lines and the shared focus outline; no `dark:` classes.
 */
import { ChevronRight } from "lucide-react";
import { SiteLink as Link } from "@/components/ui/site-link";
import { cn } from "@/lib/utils";

export interface LinkListItem {
  label: string;
  href: string;
}

/** Row classes (exported for the unit test): 48px minimum, colour change only on hover. */
export const LINK_LIST_ROW_CLASS =
  "flex min-h-12 items-center justify-between gap-4 px-4 py-3 text-[0.975rem] font-semibold text-ink-900 transition-colors hover:bg-shell/70 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink-800 sm:px-5";

export function LinkList({
  items,
  className,
  labelledBy,
}: {
  items: readonly LinkListItem[];
  className?: string;
  /** Id of the heading that names the list. */
  labelledBy?: string;
}) {
  return (
    <ul
      aria-labelledby={labelledBy}
      className={cn("divide-y divide-ink-200 overflow-hidden rounded-[var(--radius-card)] border border-ink-200 bg-paper", className)}
    >
      {items.map((item) => (
        <li key={`${item.href} ${item.label}`}>
          <Link href={item.href} className={LINK_LIST_ROW_CLASS}>
            <span className="min-w-0">{item.label}</span>
            <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-500" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
