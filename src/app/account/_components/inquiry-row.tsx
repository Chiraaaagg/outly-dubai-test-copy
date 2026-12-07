import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/primitives";
import type { CustomerInquiryLike } from "@/components/commerce/inquiry-ui";
import { inquiryStageSentence, inquiryStatusLabel, isClosedStatus } from "@/lib/inquiry-stages";
import type { InquiryStatus } from "@/lib/types";

/** The parts of a customer inquiry the short row reads. */
export type InquiryRowLike = Pick<CustomerInquiryLike, "reference" | "status" | "items">;

/**
 * Where the inquiry is, in words: "Step 2 of 4: checking with the operator" while
 * open (the one stage sentence in `lib/inquiry-stages.ts`, so the row reads the
 * same as the track on the inquiry card), the closed label otherwise.
 */
export function inquiryRowStage(status: InquiryStatus): string {
  return isClosedStatus(status) ? inquiryStatusLabel(status) : inquiryStageSentence(status);
}

/**
 * One inquiry as a short row (owner pick 30, the account row as built; preview
 * spec P21 "Open inquiry"): what was asked for, the stage in words, the
 * reference at 14px ink-700 and one "View" link to the full inquiry card
 * with its track, agent and WhatsApp follow-up on My inquiries.
 */
export function InquiryRow({
  inquiry,
  href = "/account/inquiries",
}: {
  inquiry: InquiryRowLike;
  href?: string;
}) {
  const first = inquiry.items[0];
  const extra = inquiry.items.length - 1;

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="text-[1.02rem] leading-snug text-ink-900">
            {first ? first.title : "Trip planning request"}
            {extra > 0 && <span className="font-sans text-sm font-semibold text-ink-700"> + {extra} more</span>}
          </h3>
          <p className="mt-1 text-sm text-ink-800">{inquiryRowStage(inquiry.status)}</p>
          <p className="mt-1 text-sm tnum text-ink-700">Ref {inquiry.reference}</p>
        </div>
        <div className="flex shrink-0 flex-col">
          <ButtonLink href={href} variant="outline" size="md" className="w-full sm:w-auto">
            View<span className="sr-only"> inquiry {inquiry.reference}</span>
          </ButtonLink>
        </div>
      </div>
    </Card>
  );
}
