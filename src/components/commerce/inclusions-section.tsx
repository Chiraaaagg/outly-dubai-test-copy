import { Check, Minus } from "lucide-react";
import { Card } from "@/components/ui/primitives";
import { contentLines } from "@/lib/catalog/section-rules";

/**
 * The product page's "What's included, and what isn't" section (plan 134
 * Part B). Renders nothing when both lists are empty (blank and whitespace-only
 * lines do not count: `contentLines`, the same rule `productSections` uses,
 * frontend review 140 B3-0); with one list it shows
 * that card alone at full width under a heading that names only that list;
 * with both it is the original two-card layout. Keys carry the index so a
 * repeated hand-written line cannot produce duplicate React keys.
 */
export function InclusionsSection({
  inclusions,
  exclusions,
}: {
  inclusions: readonly string[];
  exclusions: readonly string[];
}) {
  const included = contentLines(inclusions);
  const excluded = contentLines(exclusions);
  const hasIncluded = included.length > 0;
  const hasExcluded = excluded.length > 0;
  if (!hasIncluded && !hasExcluded) return null;

  const both = hasIncluded && hasExcluded;
  const heading = both ? (
    <>What&apos;s included, and what isn&apos;t</>
  ) : hasIncluded ? (
    <>What&apos;s included</>
  ) : (
    <>What&apos;s not included</>
  );

  return (
    <section className="mt-8" aria-labelledby="inclusions">
      <h2 id="inclusions" className="text-2xl">
        {heading}
      </h2>
      <p className="mt-1.5 text-sm text-ink-600">
        Written out in full so you can compare this against any other listing without opening
        a PDF.
      </p>
      <div className={both ? "mt-4 grid gap-4 sm:grid-cols-2" : "mt-4 grid gap-4"}>
        {hasIncluded && (
          <Card className="p-5">
            <h3 className="mb-3 text-[1.02rem] text-[var(--color-success)]">Included</h3>
            <ul className="space-y-2">
              {included.map((item, i) => (
                <li key={`${item}-${i}`} className="flex gap-2.5 text-sm leading-relaxed text-ink-700">
                  <Check
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]"
                    aria-hidden="true"
                  />
                  {item}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {hasExcluded && (
          <Card className="p-5">
            <h3 className="mb-3 text-[1.02rem] text-ink-500">Not included</h3>
            <ul className="space-y-2">
              {excluded.map((item, i) => (
                <li key={`${item}-${i}`} className="flex gap-2.5 text-sm leading-relaxed text-ink-600">
                  <Minus className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </section>
  );
}
