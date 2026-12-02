"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bug, Loader2 } from "lucide-react";
import { ActivityCard } from "@/components/commerce/activity-card";
import { ComboCard, CategoryCard, CollectionCard, BenefitCard } from "@/components/commerce/cards";
import { SisterReviewCard } from "@/components/commerce/sister-reviews";
import { sisterReviews } from "@/lib/data/sister-reviews";
import { Amount, PriceBlock, CurrencyToggle } from "@/components/commerce/price";
import { CARD_METHODS, TrustSummary, PaymentMethods } from "@/components/commerce/trust";
import { WhatsAppButton, WhatsAppCard } from "@/components/commerce/whatsapp";
import { AgentCard, ConfirmFirstNote, HowItWorks, IndicativePriceNote, NextSteps, ResponsePromise } from "@/components/commerce/inquiry-ui";
import { agents } from "@/lib/inquiry";
import { DateStrip, GuestSelector, TimeSlots } from "@/components/commerce/pickers";
import { Accordion } from "@/components/ui/accordion";
import {
  Badge,
  ConfirmFirstBadge,
  FreeCancellationBadge,
  InstantBadge,
  PrivateBadge,
  SeniorFriendlyBadge,
  VegBadge,
} from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { ChipGroup } from "@/components/ui/chip-group";
import { ChipLink, RemovableChip } from "@/components/ui/chip";
import { CodeEntry } from "@/components/ui/code-entry";
import { Field } from "@/components/ui/field";
import { PhoneField } from "@/components/ui/phone-field";
import {
  ActivityCardSkeleton,
  Alert,
  Breadcrumbs,
  Card,
  EmptyState,
  ErrorState,
  SectionHeading,
  Skeleton,
} from "@/components/ui/primitives";
import { Rail, RailItem } from "@/components/ui/rail";
import { Scene, sceneKeys } from "@/components/ui/scene";
import { Sheet } from "@/components/ui/sheet";
import { Tabs } from "@/components/ui/tabs";
import { useApp } from "@/components/providers/app-provider";
import { recentEvents } from "@/lib/analytics";
import { SCENARIOS } from "@/lib/api/client";
import { activities } from "@/lib/data/activities";
import { categories } from "@/lib/data/categories";
import { collections } from "@/lib/data/collections";
import { combos } from "@/lib/data/combos";
import { comboSavings, resolvedPartCount } from "@/lib/catalog/combo-savings";
import { priceDisplayFor } from "@/lib/catalog/price-display";
import { WHATSAPP_HOURS_LINE } from "@/lib/claims";
import { EMPTY_PAX, toDateKey } from "@/lib/utils";
import type { PaxCount } from "@/lib/types";

/**
 * DESIGN SYSTEM & STATE GALLERY
 *
 * Two audiences: a designer checking that tokens and components are coherent,
 * and a reviewer who needs to see every loading / empty / error / pending state
 * without having to break a real API to get there.
 *
 * The scenario switcher at the top drives the whole app: pick one and every
 * async call in the product behaves that way (see src/lib/api/client.ts).
 * The colour and type panels follow the 21st.dev "Color Palette" branding-card
 * pattern (21st.dev/@ravikatiyar162/components/color-palette), rebuilt on our
 * own tokens.
 *
 * Frontend review 140, Batch 2 (package B2-7): the page shows the reduced set
 * (no sticker, no "OUTLYY pick" badge, no invented trust figures, no kickers)
 * and each component imported from 21st.dev in Batch 2 once, with its source
 * named in the section text: listing card, category tile, skeleton, empty
 * state, undo pill, field, chip group. CodeEntry and PhoneField are shown with
 * the field; they wrap earlier imports. See docs/design-system.md.
 */

const MEAL_CHIPS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "halal", label: "Halal" },
  { value: "none", label: "No meal" },
];

const PICKUP_CHIPS = [
  { value: "pickup", label: "Hotel pickup" },
  { value: "meet", label: "Meet at the venue" },
];

const COLOURS: { group: string; note: string; tokens: { name: string; value: string }[] }[] = [
  {
    group: "Ink",
    note: "Text, surfaces at the dark end, premium sections. Never pure black, pure black on a warm ground reads harsh.",
    tokens: [
      { name: "ink-900", value: "#14101f" },
      { name: "ink-800", value: "#241b3a" },
      { name: "ink-700", value: "#3b3054" },
      { name: "ink-600", value: "#574a71" },
      { name: "ink-500", value: "#6f6388" },
      { name: "ink-300", value: "#cdc6d8" },
      { name: "ink-200", value: "#e6e1ee" },
      { name: "ink-100", value: "#f2eff7" },
    ],
  },
  {
    group: "Sun (primary)",
    note: "Dubai sunshine and Indian marigold. Reserved for the primary action, one per view.",
    tokens: [
      { name: "sun-500", value: "#ff6a13" },
      { name: "sun-600", value: "#e85403" },
      { name: "sun-700", value: "#bd4102" },
      { name: "sun-100", value: "#ffe6d1" },
      { name: "sun-50", value: "#fff5ec" },
    ],
  },
  {
    group: "Lagoon",
    note: "Marina water. Trust signals, instant confirmation, free cancellation, security.",
    tokens: [
      { name: "lagoon-500", value: "#00a6a0" },
      { name: "lagoon-600", value: "#008783" },
      { name: "lagoon-200", value: "#8fe4dc" },
      { name: "lagoon-50", value: "#eafaf8" },
    ],
  },
  {
    group: "Sunset",
    note: "Savings and deals only. Never used for errors, a discount and a failure must not share a colour.",
    tokens: [
      { name: "sunset-500", value: "#f02e63" },
      { name: "sunset-400", value: "#ff4d7e" },
      { name: "sunset-100", value: "#ffdbe4" },
      { name: "sunset-50", value: "#fff0f4" },
    ],
  },
  {
    group: "Dune & surfaces",
    note: "Warm neutrals. The whole product sits on sand, not white.",
    tokens: [
      { name: "dune-400", value: "#f7b73f" },
      { name: "dune-200", value: "#fde2ac" },
      { name: "sand (page)", value: "#fff8f0" },
      { name: "shell", value: "#fdf3e7" },
      { name: "paper", value: "#ffffff" },
    ],
  },
  {
    group: "Semantic & channel",
    note: "WhatsApp green is a channel colour, reserved exclusively for WhatsApp affordances.",
    tokens: [
      { name: "success", value: "#047857" },
      { name: "warning", value: "#b45309" },
      { name: "danger", value: "#b91c1c" },
      { name: "info", value: "#1d4ed8" },
      { name: "whatsapp", value: "#25d366" },
    ],
  },
];

export default function DesignSystemPage() {
  const { toast, offerUndo } = useApp();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pax, setPax] = useState<PaxCount>(EMPTY_PAX);
  const [date, setDate] = useState(() => toDateKey(new Date()));
  const [time, setTime] = useState("10:00");
  const [events, setEvents] = useState<{ name: string; at: number }[]>([]);
  const [meals, setMeals] = useState<string[]>(["veg"]);
  const [pickup, setPickup] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");

  useEffect(() => {
    const t = window.setInterval(() => setEvents(recentEvents().slice(-12).reverse()), 1200);
    return () => window.clearInterval(t);
  }, []);

  // Design-system samples: every `!` in this file reads a fixed index of a static fixture list (src/lib/data), all long enough.
  const sample = activities[7]!;
  const combo = combos[1]!;
  const comboTitles = combo.includedSlugs
    .map((slug) => activities.find((a) => a.slug === slug)?.title)
    .filter((t): t is string => Boolean(t));
  const collection = collections[0]!;
  const scenario =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("mock") ?? "ok"
      : "ok";

  return (
    <div className="container-page py-6 pb-20">
      <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Design system" }]} className="mb-3" />
      <h1 className="text-[2rem] sm:text-4xl">OUTLYY design system</h1>
      <p className="mt-2 max-w-2xl text-[1.02rem] leading-relaxed text-ink-600">
        Tokens, components and every interaction state in one place. Playful but not childish;
        vibrant but disciplined. Decoration never competes with price, availability, the booking
        button or WhatsApp.
      </p>

      {/* ---------------------------------------------------- SCENARIOS */}
      <Card className="mt-6 p-5">
        <h2 className="flex items-center gap-2 text-xl">
          <Bug className="h-5 w-5 text-sun-500" aria-hidden="true" />
          State switcher
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
          Append <code className="rounded bg-ink-100 px-1 font-mono text-xs">?mock=</code> to any URL
          in the product and every async call behaves that way. This is how the error, timeout,
          sold-out, price-changed and payment-failure states are reviewable without breaking a real
          service. Currently: <strong className="font-bold text-ink-900">{scenario}</strong>.
        </p>
        <ul className="mt-3 flex flex-wrap gap-2">
          {SCENARIOS.map((s) => (
            <li key={s.id}>
              <Link
                href={`/inquiry?mock=${s.id}`}
                className="inline-flex min-h-11 items-center rounded-full border border-ink-300 bg-paper px-3 py-1.5 text-xs font-semibold text-ink-700 hover:border-ink-900"
                title={s.describes}
              >
                {s.label}
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-500">
          Try <code className="font-mono">/inquiry?mock=error</code> or{" "}
          <code className="font-mono">/activities/{sample.slug}?mock=slow</code>. Payment scenarios
          apply only to instant-mode carts, which reach <code className="font-mono">/checkout</code>.
        </p>
      </Card>

      {/* ---------------------------------------------------- BRAND */}
      <Section title="Brand direction">
        <div className="grid grid-safe gap-4 lg:grid-cols-[1.2fr_1fr]">
          <Card className="sun-wash p-6">
            <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-sun-700">
              Voice
            </p>
            <p className="mt-2 text-[1.05rem] leading-relaxed text-ink-800">
              Direct, warm and specific. We say &ldquo;Jain thali, cooked to order, no onion or
              garlic&rdquo; rather than &ldquo;dietary options available&rdquo;. We state the
              downside before the customer finds it. We never use exclamation marks to manufacture
              excitement the product hasn&apos;t earned.
            </p>
            <ul className="mt-4 space-y-1.5 text-sm text-ink-700">
              <li>
                <strong className="font-bold">Playful but not childish</strong>, illustration in
                the chrome, never in the price block.
              </li>
              <li>
                <strong className="font-bold">Vibrant but controlled</strong>, one primary colour,
                used for one job.
              </li>
              <li>
                <strong className="font-bold">Premium but approachable</strong>, deep plum for
                luxury, sand for everything else.
              </li>
            </ul>
          </Card>
          <Card className="p-6">
            <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-ink-500">
              Type scale
            </p>
            <p className="mt-3 font-display text-4xl font-extrabold leading-none">Bricolage</p>
            <p className="mt-1 text-sm text-ink-500">Display · 600/700/800 · headings only</p>
            <p className="mt-5 text-2xl font-bold">Plus Jakarta Sans</p>
            <p className="mt-1 text-sm text-ink-500">
              Body · wide apertures, reads well at 14px on mid-range Android
            </p>
            <div className="mt-5 space-y-1.5">
              <p className="font-display text-3xl font-bold">Heading 1, 2rem/3.4rem</p>
              <p className="font-display text-2xl font-bold">Heading 2, 1.75rem</p>
              <p className="text-[1.02rem] font-bold">Heading 3, 1.02rem</p>
              <p className="text-[0.95rem] text-ink-600">Body, 0.95rem, line-height 1.75</p>
              <p className="text-xs text-ink-500">Caption, 0.75rem</p>
              <p className="text-2xs font-bold uppercase tracking-[0.12em] text-ink-500">
                Kicker, 0.6875rem, facts only
              </p>
              <p className="tnum text-lg font-bold">
                <Amount money={sample.price.adult} /> · tabular numerals for all prices
              </p>
            </div>
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- COLOUR */}
      <Section title="Colour">
        <div className="space-y-5">
          {COLOURS.map((group) => (
            <div key={group.group}>
              <h3 className="text-[1.02rem]">{group.group}</h3>
              <p className="mt-0.5 max-w-2xl text-sm text-ink-600">{group.note}</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {group.tokens.map((t) => (
                  <div key={t.name} className="w-32">
                    <div
                      className="h-14 w-full rounded-[var(--radius-control)] border border-ink-200"
                      style={{ background: t.value }}
                    />
                    <p className="mt-1 text-2xs font-bold text-ink-900">{t.name}</p>
                    <p className="font-mono text-2xs uppercase text-ink-500">{t.value}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Section>

      {/* ---------------------------------------------------- SCENES */}
      <Section
        title="Illustration"
        sub="Every activity image is a deterministic SVG scene: ~2KB, no network request, no broken images, and distinct from every competitor's stock photography. Real photography drops in by passing an http URL instead of a scene key."
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {sceneKeys.map((key) => (
            <div key={key}>
              <div className="aspect-[4/3] overflow-hidden rounded-[var(--radius-control)] border border-ink-200">
                <Scene src={key} alt="" />
              </div>
              <p className="mt-1 font-mono text-2xs text-ink-500">{key}</p>
            </div>
          ))}
        </div>
      </Section>

      {/* ---------------------------------------------------- BUTTONS */}
      <Section title="Buttons" sub="Strict hierarchy: a page never has two things competing to be primary.">
        <div className="space-y-4">
          <Row label="Variants">
            <Button>Book now</Button>
            <WhatsAppButton context={{ intent: "activity" }} />
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Cancel booking</Button>
          </Row>
          <Row label="Sizes">
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large (44px+)</Button>
          </Row>
          <Row label="States">
            <Button loading loadingLabel="Confirming…">
              Book now
            </Button>
            <Button disabled>Sold out</Button>
            <ButtonLink href="#buttons">As a link</ButtonLink>
          </Row>
        </div>
      </Section>

      {/* ---------------------------------------------------- BADGES */}
      <Section
        title="Badges"
        sub="Colour is meaning. Every badge states a field of the listing. Budget: a card carries at most one badge, on the photo (Free cancellation, else Private, from cardModel); a product page shows the rest as facts. Non-refundable is never a card badge."
      >
        <Row label="Trust (product page)">
          <InstantBadge />
          <ConfirmFirstBadge />
          <FreeCancellationBadge hours={24} />
          <FreeCancellationBadge hours={0} />
        </Row>
        <Row label="Suitability (product page)">
          <VegBadge />
          <VegBadge jain />
          <SeniorFriendlyBadge />
          <PrivateBadge />
        </Row>
        <Row label="Tones">
          {(["trust", "deal", "heat", "diet", "neutral", "warn", "premium"] as const).map((tone) => (
            <Badge key={tone} tone={tone}>
              {tone}
            </Badge>
          ))}
        </Row>
      </Section>

      {/* ---------------------------------------------------- PRICE */}
      <Section title="Price" sub="Price honesty is the product. The tax line is part of the component, not garnish.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Card className="p-5">
            <PriceBlock display={priceDisplayFor(sample)} band={sample.price} />
          </Card>
          <Card className="p-5">
            <PriceBlock display={priceDisplayFor(activities[0]!)} band={activities[0]!.price} size="xl" />
          </Card>
          <Card className="p-5">
            <PriceBlock display={{ kind: "on_request" }} band={sample.price} />
            <div className="mt-4">
              <CurrencyToggle />
            </div>
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- HEADINGS */}
      <Section
        title="Section heading"
        sub="Heading and text link on one baseline; the link stays visible at every width. A kicker is used only for a fact (a count, or Sister company), never a slogan, and never on the product, cart, checkout, account, support, FAQ or 404 pages."
      >
        <Card className="p-5">
          <SectionHeading title="Worth a look" sub="One line of plain context under the heading." href="/search" />
        </Card>
      </Section>

      {/* ---------------------------------------------------- CARDS */}
      <Section
        title="Cards"
        sub="Listing card: Product Listing Card by shadcnstore (21st.dev, demo 28227), adapted. One link (the title, stretched over the card), at most one photo badge, the heart outside the link, one meta line, the price, and a pill cue that is not a link. No buttons on cards. Combo and collection cards are variants of the same card."
      >
        <div className="space-y-6">
          <div>
            <p className="mb-2 text-sm font-bold text-ink-700">Activity card: grid, compact, unavailable, row</p>
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <ActivityCard activity={sample} source="design_system" />
              <ActivityCard activity={activities[0]!} layout="compact" source="design_system" />
              <ActivityCard
                activity={activities[12]!}
                unavailable
                unavailableReason="Sold out on your dates"
                source="design_system"
              />
            </div>
            <div className="mt-4 max-w-md">
              <ActivityCard activity={activities[2]!} layout="row" source="design_system" />
            </div>
          </div>

          <div>
            <p className="mb-2 text-sm font-bold text-ink-700">Rail (scroll-snap, keyboard-navigable)</p>
            <Rail ariaLabel="Design system rail">
              {activities.slice(0, 6).map((a) => (
                <RailItem key={a.slug}>
                  <ActivityCard activity={a} layout="rail" source="design_system" />
                </RailItem>
              ))}
            </Rail>
          </div>

          <div>
            <p className="mb-2 text-sm font-bold text-ink-700">Combo and collection cards</p>
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <ComboCard
                combo={combo}
                resolution={comboSavings(combo, activities)}
                parts={activities}
                includedCount={resolvedPartCount(combo, activities)}
                includedTitles={comboTitles}
              />
              <CollectionCard collection={collection} count={collection.activitySlugs.length} />
            </div>
          </div>

          <div>
            <p className="mb-2 text-sm font-bold text-ink-700">
              Category tile: Shop by Category Grid by ziegfiroyt (21st.dev, demo 29288), adapted. The whole tile is one
              link; the count line shows only when a count is passed.
            </p>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <CategoryCard category={categories[1]!} count={4} />
              <CategoryCard category={categories[2]!} />
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            <SisterReviewCard review={sisterReviews[0]!} />
            <BenefitCard title="Support hours" detail={WHATSAPP_HOURS_LINE} />
          </div>
        </div>
      </Section>

      {/* ---------------------------------------------------- FORM KIT */}
      <Section
        title="Form kit"
        sub="Field: Email Field with Error State, with the hint line of Label with Helper Text, both by cnippet-dev (21st.dev, demos 25083 and 25066), adapted. PhoneField and CodeEntry follow the same label, hint and error layout; they wrap the Phone Input (mohitsapat) and the Input OTP of the OTP Verification Card (sean0205) imported earlier."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="space-y-5 p-5">
            <Field
              label="Email"
              type="email"
              autoComplete="email"
              hint="We send your confirmation here."
              value={email}
              onValueChange={setEmail}
            />
            <Field
              label="Hotel for pickup"
              required
              error="Enter your hotel so we can check pickup."
              defaultValue=""
            />
            <Field as="textarea" label="Anything we should know?" rows={3} />
          </Card>
          <Card className="space-y-5 p-5">
            <PhoneField
              required
              hint="We reply on WhatsApp."
              value={phone}
              onValueChange={(next) => setPhone(next)}
            />
            <CodeEntry
              sentTo="+971 •• ••• ••67"
              value={code}
              onChange={setCode}
              resendIn={0}
              onResend={() => toast({ tone: "info", title: "Code sent" })}
            />
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- CHIPS */}
      <Section
        title="Chips"
        sub="Chip Group by kuratlielia (21st.dev, demo 35042), adapted. 44px toggle chips in a named group, one tab stop, Arrow keys, Home and End. Selected is the ink-900 fill with the check mark, which is still under reduced motion."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <p className="mb-2 text-sm font-bold text-ink-900">Multiple</p>
            <ChipGroup label="Meals" options={MEAL_CHIPS} value={meals} onChange={setMeals} />
            <p className="mb-2 mt-5 text-sm font-bold text-ink-900">Single (a second tap clears it)</p>
            <ChipGroup label="Pickup" type="single" options={PICKUP_CHIPS} value={pickup} onChange={setPickup} />
          </Card>
          <Card className="p-5">
            <p className="mb-2 text-sm font-bold text-ink-900">Chip links (quick chips, browse by category)</p>
            <div className="flex flex-wrap gap-2">
              {categories.slice(0, 3).map((c) => (
                <ChipLink key={c.slug} href={`/categories/${c.slug}`}>
                  {c.shortName}
                </ChipLink>
              ))}
            </div>
            <p className="mb-2 mt-5 text-sm font-bold text-ink-900">Applied filter</p>
            <RemovableChip
              label="Hotel pickup"
              removeLabel="Remove filter: Hotel pickup"
              onRemove={() => toast({ tone: "info", title: "Filter removed" })}
            />
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- SELECTORS */}
      <Section title="Selectors" sub="Bottom sheets on mobile, inline on desktop. All targets ≥44px.">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <p className="mb-2 text-sm font-bold text-ink-900">Date strip</p>
            <DateStrip value={date} onChange={setDate} />
            <p className="mb-2 mt-5 text-sm font-bold text-ink-900">Time slots</p>
            <TimeSlots
              slots={[
                { time: "09:00", status: "available" },
                { time: "12:00", status: "limited", spotsLeft: 3 },
                { time: "15:00", status: "sold_out" },
                { time: "18:30", status: "available" },
              ]}
              value={time}
              onChange={setTime}
            />
          </Card>
          <Card className="p-5">
            <p className="mb-2 text-sm font-bold text-ink-900">Guest selector</p>
            <GuestSelector value={pax} onChange={setPax} />
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- OVERLAYS */}
      <Section title="Overlays & navigation">
        <Row label="Overlays">
          <Button variant="outline" onClick={() => setSheetOpen(true)}>
            Open bottom sheet
          </Button>
          <Button variant="outline" onClick={() => setDrawerOpen(true)}>
            Open drawer
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast({
                tone: "success",
                title: "Added to your trip",
                body: "Evening Desert Safari · Sat, 14 Sept",
                action: { label: "View trip", href: "/cart" },
              })
            }
          >
            Fire a toast
          </Button>
          <Button
            variant="outline"
            onClick={() => toast({ tone: "error", title: "Payment declined", body: "Nothing was charged." })}
          >
            Error toast
          </Button>
        </Row>

        <div className="mt-5">
          <Tabs
            items={[
              {
                id: "overview",
                label: "Overview",
                content: <p className="text-sm text-ink-600">Tab panels use the WAI-ARIA tabs pattern with roving tabindex, arrow keys, Home and End all work.</p>,
              },
              {
                id: "faq",
                label: "Accordion",
                badge: 2,
                content: (
                  <Accordion
                    items={[
                      {
                        q: "Does the price change?",
                        a: "An inquiry price is an estimate until we check your date and options with the operator. If the total changes, we’ll tell you why before you decide whether to pay.",
                      },
                      {
                        q: "How do I pay?",
                        a: "Once we’ve confirmed the price and you decide to go ahead, follow the payment instructions in the WhatsApp conversation.",
                      },
                    ]}
                  />
                ),
              },
              {
                id: "trust",
                label: "Trust",
                content: (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Card className="p-5">
                      <TrustSummary mode="instant" />
                    </Card>
                    <Card className="p-5">
                      <PaymentMethods methods={CARD_METHODS} />
                    </Card>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </Section>

      {/* ---------------------------------------------------- STATES */}
      <Section
        title="States"
        sub="Every list implements four: loading, empty, error and success. A screen that only handles the happy path is not finished."
      >
        <div className="space-y-5">
          <div>
            <p className="mb-2 text-sm font-bold text-ink-700">
              Loading: Product Grid Skeleton by cnippet-dev (21st.dev, demo 19021), adapted to the listing card block for
              block, so nothing shifts when the cards arrive
            </p>
            <div className="grid gap-5 sm:grid-cols-3">
              <ActivityCardSkeleton />
              <ActivityCardSkeleton />
              <div className="space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
                <div className="flex items-center gap-2 pt-2 text-sm text-ink-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checking live availability…
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-bold text-ink-700">
                Empty: Empty State by wensity (21st.dev, demo 27575), adapted; centred, with the brand illustration
              </p>
              <EmptyState
                illustration="search"
                title="No experiences match your search"
                body="Try different filters, or ask us about the experience you have in mind."
                action={<ButtonLink href="/search">Browse everything</ButtonLink>}
              />
            </div>
            <ErrorState
              body="The operator's system didn't respond. Try again, or ask us and we'll confirm your date directly."
              onRetry={() => toast({ tone: "info", title: "Retrying…" })}
              action={<WhatsAppButton size="sm" context={{ intent: "availability" }} />}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Alert tone="success" title="Booking confirmed">
              Your voucher is on its way to WhatsApp and email.
            </Alert>
            <Alert tone="info" title="Awaiting operator confirmation">
              Check your booking status for the operator&apos;s response and any next steps.
            </Alert>
            <Alert tone="warning" title="The price changed while you were booking">
              Was <Amount money={sample.price.adult} />, now <Amount money={activities[0]!.price.adult} />. You have not
              been charged. Confirm to continue.
            </Alert>
            <Alert tone="danger" title="That payment didn't go through">
              Your trip is exactly as you left it.
            </Alert>
          </div>

          <Card className="p-5">
            <p className="text-sm font-bold text-ink-900">Undo after a removal</p>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-600">
              Undo Pill by arihantcodes_1f7b8c4d (21st.dev, demo 29941), adapted. Shown after removing a cart line or
              unsaving from the saved list; one at a time, it clears itself after 8 seconds and pauses while hovered or
              focused. When it expires the removal stands. Escape dismisses it and never undoes.
            </p>
            <Button
              variant="outline"
              className="mt-3"
              onClick={() =>
                offerUndo({
                  message: "Removed from saved",
                  onUndo: () => toast({ tone: "info", title: "Put back on your saved list" }),
                })
              }
            >
              Show the undo pill
            </Button>
          </Card>
        </div>
      </Section>

      {/* ---------------------------------------------------- INQUIRY MODE */}
      <Section
        title="Inquiry mode"
        sub="Every element traces back to one sentence: we confirm with the operator before you pay. Sources: 21st.dev How It Works Steps (@ln-dev7/how-it-works-09), Vertical Timeline (@ln-dev7/how-it-works-02), Profile Card (@waleedkibhen/profile-card), Support Ticket Form (@cnippet-dev/v-textarea-10), Contact 01 (@shadcnspace/contact-01)."
      >
        <div className="space-y-5">
          <HowItWorks compact cta={false} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-5">
              <p className="mb-2 text-sm font-bold text-ink-700">Objection lines beside the CTA</p>
              <ConfirmFirstNote />
              <ResponsePromise className="mt-2" />
              <IndicativePriceNote className="mt-2" />
              <div className="mt-4 flex flex-wrap gap-2">
                <ConfirmFirstBadge />
              </div>
            </Card>
            <Card className="p-5">
              <p className="mb-2 text-sm font-bold text-ink-700">Agent card (only when the server assigns a person)</p>
              <AgentCard agent={agents[0]!} />
              <p className="mb-2 mt-4 text-sm font-bold text-ink-700">What happens next (no name, no time, no consent)</p>
              <NextSteps whatsappConsent={false} />
            </Card>
          </div>
          <p className="text-xs text-ink-500">
            Try the live flow: <code className="font-mono">/inquiry</code>,{" "}
            <code className="font-mono">/inquiry?mock=error</code>,{" "}
            <code className="font-mono">/inquiry/confirmation?ref=INQ-204817</code>,{" "}
            <code className="font-mono">/account/inquiries</code>.
          </p>
        </div>
      </Section>

      {/* ---------------------------------------------------- WHATSAPP */}
      <Section
        title="WhatsApp surfaces"
        sub="A conversion surface, not a support widget, and offered, never forced."
      >
        <Row label="Inline">
          <WhatsAppButton context={{ intent: "activity" }} />
          <WhatsAppButton context={{ intent: "group" }} />
          <WhatsAppButton context={{ intent: "dietary" }} />
          <WhatsAppButton context={{ intent: "checkout_help" }} />
          <WhatsAppButton context={{ intent: "quote" }} />
        </Row>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <WhatsAppCard context={{ intent: "general", placement: "design_system" }} />
          <WhatsAppCard
            tone="dark"
            context={{ intent: "concierge", placement: "design_system" }}
            title="Want this planned end to end?"
            body="A trip designer builds the itinerary, briefs every supplier and stays reachable throughout your trip."
          />
        </div>
      </Section>

      {/* ---------------------------------------------------- ANALYTICS */}
      <Section
        title="Analytics inspector"
        sub="A live tail of the client-side event buffer. Server-side is the source of truth; this exists to make events assertable in review and in tests."
      >
        <Card className="p-5">
          {events.length === 0 ? (
            <p className="text-sm text-ink-600">
              No events yet, interact with something above and they&apos;ll appear here.
            </p>
          ) : (
            <ul className="space-y-1 font-mono text-xs">
              {events.map((e, i) => (
                <li key={`${e.at}-${i}`} className="flex justify-between gap-4 border-b border-ink-100 py-1">
                  <span className="font-bold text-ink-900">{e.name}</span>
                  <span className="text-ink-500">
                    {new Date(e.at).toLocaleTimeString("en-IN")}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-ink-500">
            Also available in the console as{" "}
            <code className="font-mono">window.__outlyyEvents</code>.
          </p>
        </Card>
      </Section>

      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Bottom sheet"
        description="Bottom sheet on mobile, centred dialog from sm upwards."
        footer={
          <Button block onClick={() => setSheetOpen(false)}>
            Done
          </Button>
        }
      >
        <p className="text-sm leading-relaxed text-ink-600">
          Focus moves into the panel on open and returns to the trigger on close, Escape closes,
          Tab is trapped, and the background scroll is locked. Used by filters, sort, the guest
          selector, the calendar and the cancellation flow, solved once.
        </p>
      </Sheet>

      <Sheet
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        variant="drawer"
        title="Drawer"
        description="Right-side variant, same primitive."
      >
        <p className="text-sm text-ink-600">Used for filters on tablet and desktop.</p>
      </Sheet>
    </div>
  );
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="mt-12">
      <SectionHeading title={title} sub={sub} />
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <p className="mb-2 text-sm font-bold text-ink-700">{label}</p>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}
