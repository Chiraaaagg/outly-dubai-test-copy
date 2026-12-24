"use client";

import { useEffect, useRef, useState } from "react";
import { Building2, Clock, Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Breadcrumbs, Card } from "@/components/ui/primitives";
import { ErrorSummary } from "@/components/ui/error-summary";
import { track } from "@/lib/analytics";
import { emergencyDisplay, emergencyHref, siteConfig } from "@/lib/site-config";
import { openWhatsApp, SUPPORT_HOURS } from "@/lib/whatsapp";

const TOPICS = [
  "A booking I've made",
  "Before I book",
  "Payment or refund",
  "GST invoice",
  "Group or corporate booking",
  "Partnership or supplier enquiry",
];

/**
 * CONTACT
 *
 * The form exists for the small number of enquiries that genuinely need a
 * paper trail — invoices, corporate bookings, supplier enquiries. Everything
 * else is faster on WhatsApp, and the page says so rather than pretending a
 * form is the best channel.
 *
 * There is no contact endpoint (B-1), so the form does not pretend to send
 * (frontend review 140, FR-7, D-5): after validation it composes the message,
 * every field included, and opens WhatsApp or the email app with it. Nothing
 * is sent until the customer presses send there, and the page says so.
 */

type Channel = "whatsapp" | "email";

/** Fields the error summary lists, in page order: error key, control id, label. */
const SUMMARY_FIELDS = [
  ["name", "name", "Your name"],
  ["email", "email", "Email"],
  ["message", "message", "Message"],
] as const;

/** The whole form as one message, so no field is dropped. */
function composeContactMessage(form: { name: string; email: string; phone: string; topic: string; message: string }): string {
  return [
    `Topic: ${form.topic}`,
    "",
    form.message.trim(),
    "",
    `Name: ${form.name.trim()}`,
    `Email: ${form.email.trim()}`,
    form.phone.trim() ? `Phone: ${form.phone.trim()}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

export default function ContactPage() {
  const [form, setForm] = useState({ name: "", email: "", phone: "", topic: TOPICS[0] ?? "", message: "" });
  const [handedOff, setHandedOff] = useState<Channel | null>(null);
  const channel = useRef<Channel>("whatsapp");
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Set when a send is refused by validation; focus then moves to the first
  // field with an error, after the errors have rendered.
  const focusFirstError = useRef(false);
  const summary = SUMMARY_FIELDS.flatMap(([key, id, label]) =>
    errors[key] ? [{ id, label, message: errors[key] }] : [],
  );

  useEffect(() => {
    if (!focusFirstError.current) return;
    focusFirstError.current = false;
    const first = SUMMARY_FIELDS.find(([key]) => errors[key]);
    if (first) document.getElementById(first[1])?.focus();
  }, [errors]);
  const emergency = emergencyDisplay();
  const emergencyTel = emergencyHref();
  const entity = [siteConfig.legalName, siteConfig.dubaiLicence && `Dubai DET licence ${siteConfig.dubaiLicence}`, siteConfig.vatTrn && `TRN ${siteConfig.vatTrn}`, siteConfig.gstin && `GSTIN ${siteConfig.gstin}`]
    .filter(Boolean)
    .join(" · ");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) next.email = "Enter a valid email address.";
    if (!form.message.trim()) next.message = "Tell us what you need help with.";
    setErrors(next);
    if (Object.keys(next).length) {
      focusFirstError.current = true;
      return;
    }

    const text = composeContactMessage(form);
    track("support_contacted", { page_type: "contact_form", filters: form.topic });
    if (channel.current === "email" && siteConfig.supportEmail) {
      const subject = encodeURIComponent(`OUTLYY: ${form.topic}`);
      window.location.href = `mailto:${siteConfig.supportEmail}?subject=${subject}&body=${encodeURIComponent(text)}`;
      setHandedOff("email");
    } else {
      openWhatsApp({ intent: "general", question: text, placement: "contact_form" });
      setHandedOff("whatsapp");
    }
  };

  return (
    <div className="container-page py-6 pb-20">
      <div className="mx-auto max-w-4xl">
        <Breadcrumbs items={[{ label: "Dubai", href: "/" }, { label: "Contact" }]} className="mb-3" />
        <h1 className="text-[1.75rem] sm:text-3xl">Contact us</h1>
        <p className="mt-1.5 text-[0.95rem] text-ink-600">
          For help with an existing booking, message us on WhatsApp and have your booking reference ready.
        </p>

        <div className="mt-8 grid grid-safe gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-start">
          <Card className="p-5">
            <h2 className="text-xl">Send us a message</h2>
            <p className="mt-1.5 text-sm text-ink-600">
              Write your message here, then send it on WhatsApp or by email.
            </p>
            {/* noValidate: the checks in `submit` are the only ones, so every error
                reads the same way (in the field, in the summary) and none is a browser bubble. */}
            <form data-clarity-mask="true" onSubmit={submit} className="mt-4 space-y-4" noValidate>
              <ErrorSummary items={summary} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Your name"
                  id="name"
                  value={form.name}
                  onValueChange={(v) => setForm({ ...form, name: v })}
                  error={errors.name}
                  required
                />
                <Field
                  label="Email"
                  id="email"
                  type="email"
                  value={form.email}
                  onValueChange={(v) => setForm({ ...form, email: v })}
                  error={errors.email}
                  required
                />
              </div>
              {/* Not required: the shared Field adds "(optional)" to the label. */}
              <Field
                label="Phone"
                id="phone"
                value={form.phone}
                onValueChange={(v) => setForm({ ...form, phone: v })}
                hint="Only if you'd rather we called."
              />
              {/* `required` only to keep "(optional)" off a select that always has a value. */}
              <Field
                as="select"
                label="What's it about?"
                id="topic"
                value={form.topic}
                onValueChange={(v) => setForm({ ...form, topic: v })}
                required
              >
                {TOPICS.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Field>
              <Field
                as="textarea"
                label="Message"
                id="message"
                rows={5}
                value={form.message}
                onValueChange={(v) => setForm({ ...form, message: v })}
                error={errors.message}
                required
              />

              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="lg" onClick={() => {
                    channel.current = "whatsapp";
                  }}>
                  Open WhatsApp with this message
                </Button>
                {siteConfig.supportEmail && (
                  <Button type="submit" size="lg" variant="outline" onClick={() => {
                      channel.current = "email";
                    }}>
                    Open an email with this message
                  </Button>
                )}
              </div>
              <p className="text-xs text-ink-600">
                This opens WhatsApp or your email app. Nothing is sent until you press send there.
              </p>
              <p role="status" className="text-sm font-semibold text-ink-900">
                {handedOff === "email"
                  ? "Your message is ready in your email app. Press send there."
                  : handedOff === "whatsapp"
                    ? "Your message is ready in WhatsApp. Press send there."
                    : ""}
              </p>
            </form>
          </Card>

          <div className="space-y-4">
            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-lg">
                <MessageCircle className="h-5 w-5 text-whatsapp" aria-hidden="true" />
                Contact us on WhatsApp
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
                Our team is available from {SUPPORT_HOURS}.
              </p>
              <div className="mt-3">
                <WhatsAppButton block context={{ intent: "general", placement: "contact" }} />
              </div>
            </Card>

            <Card className="p-5">
              <h2 className="text-lg">Other ways</h2>
              <ul className="mt-3 space-y-3 text-sm">
                {emergency && emergencyTel && (
                  <li className="flex gap-2.5">
                    <Phone className="mt-0.5 h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                    <span>
                      <strong className="block font-bold text-ink-900">24/7 emergency</strong>
                      <a href={emergencyTel} className="relative after:absolute after:-inset-x-1 after:-inset-y-3.5 after:content-[''] text-ink-600 underline">
                        {emergency}
                      </a>
                    </span>
                  </li>
                )}
                {siteConfig.supportEmail && (
                  <li className="flex gap-2.5">
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                    <span>
                      <strong className="block font-bold text-ink-900">Email</strong>
                      <a href={`mailto:${siteConfig.supportEmail}`} className="relative after:absolute after:-inset-x-1 after:-inset-y-3.5 after:content-[''] text-ink-600 underline">
                        {siteConfig.supportEmail}
                      </a>
                    </span>
                  </li>
                )}
                <li className="flex gap-2.5">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                  <span>
                    <strong className="block font-bold text-ink-900">Hours</strong>
                    <span className="text-ink-600">{SUPPORT_HOURS}</span>
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                  <span>
                    <strong className="block font-bold text-ink-900">Registered office</strong>
                    <span className="text-ink-600">{siteConfig.registeredAddress ?? "Dubai, United Arab Emirates"}</span>
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                  <span>
                    <strong className="block font-bold text-ink-900">Registered entity</strong>
                    <span className="text-ink-600">{entity}</span>
                  </span>
                </li>
              </ul>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
