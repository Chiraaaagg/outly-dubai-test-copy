import Link from "next/link";
import { RecoveryForm } from "@/components/commerce/order-status/recovery-form";
import { SupportLink } from "@/components/commerce/order-status/support";
import { Breadcrumbs, Card } from "@/components/ui/primitives";
import { recoveryCodeChannels } from "./recovery-channels";

/**
 * FIND YOUR BOOKING (doc 22 §23 B5, §26 F23)
 *
 * Reference plus the phone number or email used to book. The form sends a
 * one-time code when, and only when, those match the order's verified
 * contact, and always shows the same message either way; the code opens the
 * order's status page on this device. No password, no account.
 *
 * Orders our team arranged are reached by signing in to My trips. Frontend
 * review Batch 4, B4-1 (FR-44): the form comes first, with one sign-in link
 * below it in neutral words (no sign-in alert or second primary button above
 * the form, and no "phone number" wording now that sign-in is not only by
 * phone).
 *
 * Post-payment batch A1: the form offers only the channels that can deliver
 * a code right now (`recoveryCodeChannels`, from the server), and the intro
 * names them; never a phone code while texts cannot be sent.
 *
 * No analytics on this page (PRV-4).
 *
 * The Help page's booking finder (frontend review 140, Batch 7) is a plain
 * GET form to `/manage-booking?reference=…`: that reference prefills the
 * form's reference field, display only (trimmed, capped, upper-cased); the
 * visitor still adds the contact and sends the form.
 */
export const dynamic = "force-dynamic";

/** A booking reference is short; anything longer in the URL is not one, so it is cut, never trusted. */
const MAX_REFERENCE_LENGTH = 40;

function referenceFromUrl(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const clean = raw?.trim().slice(0, MAX_REFERENCE_LENGTH).toUpperCase();
  return clean || undefined;
}

export default async function ManageBookingPage({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string | string[] }>;
}) {
  const [channels, params] = await Promise.all([recoveryCodeChannels(), searchParams]);
  const reference = referenceFromUrl(params.reference);
  const contact =
    channels.length > 1 ? "the phone number or email you booked with" : channels[0] === "phone" ? "the phone number you booked with" : "the email you booked with";
  return (
    <div className="container-page py-6 pb-20">
      <div className="mx-auto max-w-2xl">
        <Breadcrumbs items={[{ label: "Dubai", href: "/" }, { label: "Find my booking" }]} className="mb-3" />
        <h1 className="text-[1.75rem] sm:text-3xl">Find your booking</h1>
        <p className="mt-1.5 text-[0.95rem] text-ink-600">
          No account needed. Enter your booking reference and {contact}, and we&apos;ll send you a code to open it.
        </p>

        <RecoveryForm channels={channels} defaultReference={reference} />

        <p className="mt-5 text-sm text-ink-600" data-testid="trips-sign-in">
          Booked through our team, or have an account?{" "}
          <Link href="/login?next=%2Faccount%2Fbookings" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
            Sign in to My trips
          </Link>
        </p>

        <Card className="mt-6 p-5">
          <h2 className="text-lg">Lost your reference?</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
            Message us the phone number or email you booked with and we&apos;ll help you find it.
          </p>
          <div className="mt-3">
            <SupportLink size="sm" />
          </div>
        </Card>
      </div>
    </div>
  );
}
