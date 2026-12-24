"use client";

import { Suspense, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Phone, Sparkles } from "lucide-react";
import { ActivityCard } from "@/components/commerce/activity-card";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Breadcrumbs, Card, SectionHeading, Skeleton } from "@/components/ui/primitives";
import { Scene } from "@/components/ui/scene";
import { track } from "@/lib/analytics";
import { useCatalog } from "@/lib/catalog/client";
import { SUPPORT_HOURS_SHORT } from "@/lib/claims";
import { emergencyDisplay, emergencyHref, siteConfig } from "@/lib/site-config";
import { openWhatsApp } from "@/lib/whatsapp";

/**
 * CONCIERGE / REQUEST A QUOTE (Persona C)
 *
 * A lead form, not a cart. Mr. Khanna will not use self-serve, judges
 * credibility in the first thirty seconds, and often delegates to an assistant
 * who will phone. So: premium treatment and a phone number that a person
 * answers.
 *
 * There is no concierge endpoint (B-1), so the form does not pretend to send
 * (frontend review 140, FR-7, D-5): after validation it composes the request,
 * every field included (email and budget too), and opens WhatsApp or the
 * email app with it. No named coordinator, reply time or supplier scoring is
 * promised (D-1, D-2).
 */

type Channel = "whatsapp" | "email";

interface ConciergeForm {
  name: string;
  phone: string;
  email: string;
  dates: string;
  guests: string;
  budget: string;
  notes: string;
}

/** The whole form as one message, so no field is dropped. */
function composeConciergeMessage(form: ConciergeForm, activity?: string): string {
  const line = (label: string, value: string) => (value.trim() ? `${label}: ${value.trim()}` : null);
  return [
    line("Name", form.name),
    line("Phone", form.phone),
    line("Email", form.email),
    activity ? `Quoting for: ${activity}` : null,
    line("Dates in Dubai", form.dates),
    line("Number of guests", form.guests),
    line("Budget", form.budget),
    form.notes.trim() ? `\n${form.notes.trim()}` : null,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

export default function ConciergePage() {
  return (
    <Suspense fallback={<div className="container-page py-10"><Skeleton className="h-96 w-full rounded-[var(--radius-tile)]" /></div>}>
      <ConciergeInner />
    </Suspense>
  );
}

function ConciergeInner() {
  const params = useSearchParams();
  const { activities } = useCatalog();
  const sku = params.get("sku");
  const prefilled = sku ? activities.find((a) => a.slug === sku) : undefined;
  const deskPhone = emergencyDisplay();
  const deskPhoneHref = emergencyHref();

  const [form, setForm] = useState<ConciergeForm>({
    name: "",
    phone: "",
    email: "",
    dates: "",
    guests: "2",
    budget: "",
    notes: prefilled ? `Interested in: ${prefilled.title}` : "",
  });
  const [handedOff, setHandedOff] = useState<Channel | null>(null);
  const channel = useRef<Channel>("whatsapp");

  const premium = activities.filter((a) => a.tier === "D" || a.tier === "C").slice(0, 3);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.phone.trim()) return;
    const text = composeConciergeMessage(form, prefilled?.title);
    track("quote_requested", {
      activity_slug: sku ?? undefined,
      guest_count: Number(form.guests),
      rail: "assisted",
    });
    if (channel.current === "email" && siteConfig.supportEmail) {
      const subject = encodeURIComponent(prefilled ? `Request a quote: ${prefilled.title}` : "Request a quote");
      window.location.href = `mailto:${siteConfig.supportEmail}?subject=${subject}&body=${encodeURIComponent(text)}`;
      setHandedOff("email");
    } else {
      openWhatsApp({ intent: "concierge", question: text, placement: "concierge_form" });
      setHandedOff("whatsapp");
    }
  };

  return (
    <>
      <section className="night-wash relative overflow-hidden border-b border-ink-800">
        <div className="absolute inset-0 opacity-40">
          <Scene src="luxury-night" alt="" />
        </div>
        <div className="container-page relative py-14 text-white sm:py-20">
          <Breadcrumbs
            items={[{ label: "Dubai", href: "/" }, { label: "Concierge" }]}
            className="mb-4 [&_a]:text-white/60 [&_span]:text-white"
          />
          <h1 className="max-w-3xl text-[2.1rem] leading-tight text-white sm:text-5xl">
            Tell us what you want. We arrange it.
          </h1>
          <p className="mt-4 max-w-2xl text-[1.05rem] leading-relaxed text-white/80">
            Private yacht charters, helicopter flights, exclusive desert camps, chauffeured days and
            full multi-day itineraries. We reply on WhatsApp or email, {SUPPORT_HOURS_SHORT}.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            {deskPhone && deskPhoneHref && (
              <a
                href={deskPhoneHref}
                className="inline-flex min-h-13 items-center gap-2 rounded-[var(--radius-control)] bg-white px-5 font-bold text-ink-900"
              >
                <Phone className="h-[1.15rem] w-[1.15rem]" />
                {deskPhone}
              </a>
            )}
            <WhatsAppButton
              size="lg"
              variant="whatsapp"
              context={{ intent: "concierge", placement: "concierge_hero" }}
            />
          </div>
        </div>
      </section>

      <div className="container-page grid grid-safe gap-8 py-12 lg:grid-cols-[1.15fr_1fr] lg:items-start">
        <Card className="p-6">
          <h2 className="text-2xl">Request a quote</h2>
          <p className="mt-1.5 text-sm text-ink-600">
            Share the details of your trip, then send them on WhatsApp or by email.
          </p>

          {prefilled && (
            <div className="mt-4 flex items-center gap-3 rounded-[var(--radius-control)] bg-shell p-3">
              <span className="h-12 w-14 shrink-0 overflow-hidden rounded-lg">
                {/* DECISION (batch D): a listing with no images passes undefined here, as today; see toCartItem in lib/pricing.ts. */}
                <Scene src={prefilled.images[0] as string} alt="" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-bold uppercase tracking-wide text-ink-500">
                  Quoting for
                </p>
                <p className="truncate text-sm font-bold text-ink-900">{prefilled.title}</p>
              </div>
            </div>
          )}

          <form data-clarity-mask="true" onSubmit={submit} className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Your name"
                id="c-name"
                value={form.name}
                onValueChange={(v) => setForm({ ...form, name: v })}
                required
              />
              <Field
                label="Phone"
                id="c-phone"
                value={form.phone}
                onValueChange={(v) => setForm({ ...form, phone: v })}
                hint="We'll call this number."
                required
              />
            </div>
            <Field
              label="Email"
              id="c-email"
              type="email"
              value={form.email}
              onValueChange={(v) => setForm({ ...form, email: v })}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Dates in Dubai"
                id="c-dates"
                value={form.dates}
                onValueChange={(v) => setForm({ ...form, dates: v })}
                hint="Approximate is fine."
              />
              <Field
                label="Number of guests"
                id="c-guests"
                value={form.guests}
                onValueChange={(v) => setForm({ ...form, guests: v })}
              />
            </div>
            {/* Not required: the shared Field adds "(optional)" to the label. */}
            <Field
              label="Budget"
              id="c-budget"
              value={form.budget}
              onValueChange={(v) => setForm({ ...form, budget: v })}
              hint="Helps us quote the right boat or aircraft first time."
            />
            <Field
              as="textarea"
              label="What are you looking for?"
              id="c-notes"
              rows={4}
              value={form.notes}
              onValueChange={(v) => setForm({ ...form, notes: v })}
              placeholder="Private yacht for an anniversary · full-day chauffeur · Jain catering on board · proposal setup"
            />

            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                type="submit"
                size="lg"
                block
                onClick={() => {
                  channel.current = "whatsapp";
                }}
              >
                Open WhatsApp with this message
              </Button>
              {siteConfig.supportEmail && (
                <Button
                  type="submit"
                  size="lg"
                  block
                  variant="outline"
                  onClick={() => {
                    channel.current = "email";
                  }}
                >
                  Open an email with this message
                </Button>
              )}
            </div>
            <p className="text-center text-xs text-ink-600">
              This opens WhatsApp or your email app. Nothing is sent until you press send there.
            </p>
            <p role="status" className="text-center text-sm font-semibold text-ink-900">
              {handedOff === "email"
                ? "Your message is ready in your email app. Press send there."
                : handedOff === "whatsapp"
                  ? "Your message is ready in WhatsApp. Press send there."
                  : ""}
            </p>
            <p className="text-center text-xs text-ink-500">
              No payment, no obligation. We&apos;ll tell you honestly if what you want isn&apos;t
              possible on your dates.
            </p>
          </form>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <h2 className="text-lg">What you get</h2>
            <ul className="mt-3 space-y-3 text-sm">
              {[
                {
                  icon: Sparkles,
                  title: "Occasions handled properly",
                  body: "Cake, décor, a photographer briefed on where to stand, a proposal set up away from the crowd. No planning fee.",
                },
              ].map((item) => (
                <li key={item.title} className="flex gap-3">
                  <item.icon className="mt-0.5 h-4.5 w-4.5 shrink-0 text-sun-500" aria-hidden="true" />
                  <span>
                    <strong className="block font-bold text-ink-900">{item.title}</strong>
                    <span className="text-ink-600">{item.body}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>

          <Card className="p-5">
            <h2 className="text-lg">Invoicing</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
              GST-compliant invoices with company billing details as standard. Bank transfer accepted
              for corporate bookings.
            </p>
          </Card>
        </div>
      </div>

      {/* No heading over an empty list (FR-3). */}
      {premium.length > 0 && (
        <section className="container-page pb-16">
          <SectionHeading title="Premium experiences" href="/categories/luxury-experiences" />
          <div className="grid gap-5 sm:grid-cols-3">
            {premium.map((a, i) => (
              <ActivityCard key={a.slug} activity={a} position={i + 1} source="concierge" />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
