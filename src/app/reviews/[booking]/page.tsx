import { notFound } from "next/navigation";

/**
 * REVIEW SUBMISSION — withdrawn (frontend review 140, FR-7).
 *
 * The form read a development fixture for the booking and sent the review to a
 * mock that stored nothing, then thanked the customer anyway. There is no
 * review endpoint yet, so every `/reviews/<reference>` answers 404 until one
 * exists. `reviews/layout.tsx` keeps the route out of search (`noindex`).
 */
export default function ReviewPage(): never {
  notFound();
}
