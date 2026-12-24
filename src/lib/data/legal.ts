/**
 * Trust & legal page content.
 *
 * Written against the verified company facts recorded in
 * `docs/legal-compliance-audit.md` (H P D Tourism L.L.C, Dubai DET licence
 * 843819, tour-operator activity, TRN 100598421400003, principal/merchant of
 * record, VAT-inclusive AED pricing, per-activity cancellation terms, the
 * website in Vercel bom1 (Mumbai) with the database still in the United
 * States, staff in the UAE and India).
 *
 * Still NOT lawyer-reviewed. These are the product's plain-language drafts in
 * the style the PRD demands; counsel qualified in the UAE (PDPL, Consumer
 * Protection Law 15/2020, DET tourism rules) and India (DPDP Act 2023,
 * Consumer Protection Act 2019) must review them before launch. Every company
 * identifier comes from `siteConfig`, so an unset value renders nothing rather
 * than a placeholder.
 *
 * Frontend review 140, Batch 7 (B7-1): only structure and links changed here
 * (cookie lists as table rows, internal references as links); the wording is
 * unchanged until the owner approves a sentence (O-1 holds two of them). The
 * About page is no longer a legal page: it has its own layout in
 * `src/app/about/page.tsx`.
 *
 * 3 Dec 2026 (owner: "Update privacy page"; security audit batch 1): the
 * privacy sign-in line and processor list follow the code (email code,
 * Google sign-in, Cloudflare Turnstile; SMS codes and MSG91 only while
 * SMS_OTP_ENABLED is on), and the cookie table lists every cookie the code
 * sets. Still to be checked by counsel like the rest.
 */

import { entityLine, siteConfig } from "@/lib/site-config";

/**
 * One row of a cookie table (Name · Purpose · Lifetime). The measurement rows
 * are the policy's own words, split at the separators of the line they came
 * from (frontend review 140, P27; `legal.test.ts` pins them to their original
 * lines). The strictly necessary rows were rewritten on 3 Dec 2026 to list
 * every cookie the code sets, with lifetimes taken from the setters;
 * `legal.test.ts` pins them row by row. `note` is the rest of a line that says
 * more than the three columns hold.
 */
export interface LegalTableRow {
  name: string;
  purpose: string;
  lifetime?: string;
  note?: string;
}

/** A phrase inside a section's text that links to another page. The text is matched as written; the first match links. */
export interface LegalLink {
  text: string;
  href: string;
}

export interface LegalSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
  /** Cookie list as a three-column table; the table caption is the section heading. */
  table?: LegalTableRow[];
  /** Internal references in this section's paragraphs and bullets that become links. */
  links?: LegalLink[];
}

export interface LegalPage {
  slug: string;
  title: string;
  intro: string;
  updated: string;
  sections: LegalSection[];
}

/** A run of legal text: plain, or a link (`mailto:` for an email address, a path for an internal reference). */
export interface LegalSegment {
  text: string;
  href?: string;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/**
 * Splits a sentence into plain runs and links without changing a character:
 * every email address becomes a `mailto:` link, and the first occurrence of
 * each `links[].text` links to its page. Overlaps keep the earlier match.
 * Joining the `text` of the result gives back the input exactly.
 */
export function splitLegalText(text: string, links: readonly LegalLink[] = []): LegalSegment[] {
  const found: { start: number; end: number; href: string }[] = [];
  for (const m of text.matchAll(EMAIL)) {
    const at = m.index ?? 0;
    found.push({ start: at, end: at + m[0].length, href: `mailto:${m[0]}` });
  }
  for (const link of links) {
    const at = text.indexOf(link.text);
    if (at >= 0) found.push({ start: at, end: at + link.text.length, href: link.href });
  }
  found.sort((a, b) => a.start - b.start);
  const out: LegalSegment[] = [];
  let cursor = 0;
  for (const f of found) {
    if (f.start < cursor) continue;
    if (f.start > cursor) out.push({ text: text.slice(cursor, f.start) });
    out.push({ text: text.slice(f.start, f.end), href: f.href });
    cursor = f.end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) });
  return out;
}

const UPDATED = "22 September 2026";
/** Pages whose payment wording changed with the owner's sign-off on 2 Dec 2026 (O-1). */
const PAYMENT_WORDING_UPDATED = "2 December 2026";
/**
 * Privacy and cookie pages: Microsoft Clarity, PostHog and the account id
 * (analytics plan O5, release O-R3). Copy approved by the owner on
 * 8 Dec 2026 as drafted in analytics-plan/O-R3-COPY-DRAFT.md.
 */
const ANALYTICS_TOOLS_UPDATED = "8 December 2026";

/**
 * The SMS code switch (security audit L10, `src/lib/sms-otp-switch.mjs`):
 * the server's SMS_OTP_ENABLED, inlined into both bundles by next.config.mjs
 * as NEXT_PUBLIC_SMS_OTP_ENABLED = "on" | "off". Off (the default) means no
 * SMS code is sent and MSG91 receives nothing, so the privacy policy names the
 * phone code and MSG91 only while it is on. Read once at import, like
 * `src/lib/msg91-widget.ts`: a test that changes it re-imports this module.
 */
const SMS_CODES_ON = process.env.NEXT_PUBLIC_SMS_OTP_ENABLED === "on";

const company = siteConfig.legalName ?? "the company operating OUTLYY";
const identity = entityLine() ?? "";
const address = siteConfig.registeredAddress;
const supportEmail = siteConfig.supportEmail;
const grievance = siteConfig.grievanceName && siteConfig.grievanceEmail ? `${siteConfig.grievanceName} (${siteConfig.grievanceEmail})` : undefined;
const trn = siteConfig.vatTrn;

/** "…, Office 1202, …" appended only when the address is configured. */
const atAddress = address ? ` Registered office: ${address}.` : "";

const pages = {
  "cancellation-policy": {
    slug: "cancellation-policy",
    title: "Cancellation & refund policy",
    updated: UPDATED,
    intro:
      "Each experience carries its own cancellation terms, set by the operator who runs it. The terms that apply to you are the ones shown on the listing and repeated in your confirmation, this page explains how they work and how to use them.",
    sections: [
      {
        heading: "The policy on your listing is the policy that applies",
        paragraphs: [
          "Cancellation windows differ by experience: some are free to cancel up to 24 or 48 hours before, some are non-refundable from the moment the operator confirms, and a few are refundable only if the operator cancels. Every listing states its own window before you enquire, and we repeat it in writing when we confirm your booking.",
          "If the listing and your written confirmation ever disagree, the written confirmation wins, it is the document that reflects what the operator actually confirmed for your date.",
        ],
      },
      {
        heading: "How to cancel",
        paragraphs: [
          `Message us on WhatsApp${siteConfig.whatsappNumber ? "" : ""} or email ${supportEmail ?? "our support address"} with your reference number. A cancellation is effective from the moment we receive it, not from when we reply, and we send written confirmation of the outcome.`,
          `Requests sent outside our hours (${siteConfig.supportHours}) are timestamped on arrival, so a message sent at 11pm the night before a free-cancellation deadline counts as sent at 11pm.`,
        ],
      },
      {
        heading: "When you get your money back",
        paragraphs: [
          "Where the listing's terms give you a refund, we return the amount to the original payment method. Bank and card processing times are outside our control; the money usually appears within five to ten working days of us releasing it.",
          "Where the listing's terms do not give you a refund, we will still ask the operator on your behalf. Some operators allow a date change instead of a refund, and we will always try that before telling you no.",
        ],
      },
      {
        heading: "If we or the operator cancel",
        paragraphs: [
          "If an experience cannot run, weather, safety, mechanical failure, an operator shortfall, you choose between a full refund of what you paid us and a rebooking on another date at the same price, even if that date is priced higher.",
          "We tell you as soon as we know. We do not hold a cancellation back in the hope that it resolves itself.",
        ],
      },
      {
        heading: "If something goes wrong on the day",
        paragraphs: [
          `Contact us immediately, while the problem is still fixable, on WhatsApp during our hours (${siteConfig.supportHours})${siteConfig.emergencyPhone ? ", or on the emergency number printed on your confirmation at any time" : ""}. Tell us what happened and, where you can, send a photograph.`,
          "What we can put right depends on the operator's terms and on what actually happened; we will tell you honestly what is recoverable and what is not, and we pursue the operator ourselves rather than asking you to do it.",
        ],
      },
      {
        heading: "Your statutory rights",
        paragraphs: [
          "Nothing in this policy removes rights you have under the UAE Consumer Protection Law (Federal Law 15 of 2020) or under the consumer law of your own country of residence.",
        ],
      },
    ],
  },

  "price-guarantee": {
    slug: "price-guarantee",
    title: "How our prices work",
    updated: PAYMENT_WORDING_UPDATED,
    intro:
      "Tickets you can book online show their final price and are paid by card on Stripe's payment page. For experiences we check first, the listing price is indicative until we confirm availability and the final price with the operator. This page explains exactly what the number on a listing means.",
    sections: [
      {
        heading: "Indicative until confirmed",
        paragraphs: [
          "Tickets you book online are paid by card on Stripe's payment page. For experiences we check first, you send an enquiry, we check the date and the exact price with the operator, and we come back to you in writing with the confirmed price before anything is payable. For those experiences the listing price is our best current information, not a quotation.",
          "If the confirmed price is higher than the listing price, you are free to walk away, you owe nothing until you accept a written confirmation.",
        ],
      },
      {
        heading: "What the price includes",
        paragraphs: [
          `Prices are quoted inclusive of UAE VAT${trn ? ` (TRN ${trn})` : ""} and of the taxes and fees the operator charges. Optional extras, transfers, upgrades, add-ons, are priced separately and are never added silently.`,
          "Where an experience is priced per person, the listing says so; where it is priced per vehicle, boat or group, the listing says that instead.",
        ],
      },
      {
        heading: "Rupee prices and currency",
        paragraphs: [
          "Indian rupee amounts are shown as a convenience conversion of the dirham price at a recent rate. The contract and any payment are in UAE dirhams unless we tell you otherwise in writing, and your bank's exchange rate and any foreign-transaction fee it charges are outside our control.",
        ],
      },
      {
        heading: "What we will not do",
        paragraphs: [
          "We do not add booking fees, service fees or card surcharges after a confirmed price. We do not quote a lead-in price that no real date can be booked at. If we cannot honour a price we quoted in writing, we say so and you are released from the booking.",
        ],
      },
    ],
  },

  terms: {
    slug: "terms",
    title: "Terms of service",
    updated: PAYMENT_WORDING_UPDATED,
    intro: `${identity || `These terms are between you and ${company}.`} They cover how enquiries, confirmations and bookings work.`,
    sections: [
      {
        heading: "Who you are contracting with",
        paragraphs: [
          `${company}${siteConfig.dubaiLicence ? `, licensed as a tour operator by the Dubai Department of Economy and Tourism under licence ${siteConfig.dubaiLicence}` : ""}, trades as OUTLYY and is the company you contract with.${atAddress}${trn ? ` VAT registration (TRN) ${trn}.` : ""}`,
          "We sell the experiences on this site in our own name. Individual activities are delivered on the ground by licensed operators we contract with; we remain responsible to you for the booking itself, for the accuracy of what we told you, and for supporting you before, during and after.",
        ],
      },
      {
        heading: "Enquiries, confirmations and bookings",
        paragraphs: [
          "Sending an enquiry does not create a booking and does not oblige you to pay anything. We check the date and price with the operator and reply with a written confirmation during our working hours.",
          `For tickets you book online, the booking exists once your card payment is authorised on Stripe's payment page. For experiences we check first, it exists when you accept our written confirmation and we receive payment. Payment is made to ${company}; we are the merchant of record for your booking.`,
          `Our working hours are ${siteConfig.supportHours}. Enquiries that arrive outside those hours are answered when we next open.`,
        ],
      },
      {
        heading: "Prices, taxes and currency",
        paragraphs: [
          `Prices for tickets you book online are final when you pay. For experiences we check first, listing prices are indicative until confirmed in writing. Prices are inclusive of UAE VAT${trn ? "" : " where VAT applies"}. Rupee amounts are a convenience conversion; the contract currency is UAE dirhams unless stated otherwise in writing.`,
          "Optional extras are priced separately and shown before you accept. We do not add fees after a confirmed price.",
        ],
      },
      {
        heading: "Cancellations and changes",
        paragraphs: [
          "Each experience carries the operator's own cancellation terms, shown on the listing and repeated in your confirmation. Those terms govern your booking; our cancellation policy page explains how to use them and what we do when an experience is cancelled by us or by the operator.",
        ],
        links: [{ text: "our cancellation policy page", href: "/cancellation-policy" }],
      },
      {
        heading: "Your responsibilities",
        paragraphs: [
          "Give us accurate traveller details, a working phone number, and any dietary, medical, mobility or age-related requirement at the time of enquiry rather than on the day. Several experiences cannot accommodate a requirement disclosed at the meeting point.",
          "Arrive at the stated time and place. Operators do not wait, and a missed departure is generally not refundable.",
        ],
        bullets: [
          "Carry valid photo identification; several venues and all Abu Dhabi routes require it",
          "Follow the operator's safety instructions, they may refuse participation on safety grounds",
          "Tell us immediately if something goes wrong, while it is still fixable",
          "You are responsible for your own visas, insurance and fitness to take part",
        ],
      },
      {
        heading: "Content, reviews and intellectual property",
        paragraphs: [
          `The OUTLYY name, the site design, the written descriptions and the arrangement of this catalogue belong to ${company}. Photographs are either licensed stock, supplied by the operator, or our own; third-party names and logos belong to their owners and their appearance here does not imply endorsement.`,
          "Where we publish reviews of a sister brand in our group, they are labelled as such and linked to their original source. We do not publish invented reviews and we do not represent another business's reviews as our own.",
          "You may not copy, scrape or republish our catalogue, prices or descriptions without written permission.",
        ],
      },
      {
        heading: "Liability",
        paragraphs: [
          "Our liability for a booking is limited to the amount you paid for that booking, except where the law does not permit such a limit, including death or personal injury caused by our negligence, fraud, and rights you have under the UAE Consumer Protection Law or under the consumer law of your country of residence.",
          "We are not liable for losses caused by events outside our reasonable control, weather, road closures, government action, operator failure that we could not reasonably have foreseen, though our cancellation policy describes what we refund in those situations regardless of fault.",
        ],
      },
      {
        heading: "Governing law",
        paragraphs: [
          "These terms are governed by the laws of the United Arab Emirates as applied in the Emirate of Dubai, and the courts of Dubai have jurisdiction. This does not deprive you of the protection of mandatory consumer law in your country of residence.",
        ],
      },
      {
        heading: "Contact",
        paragraphs: [
          [supportEmail ? `Email ${supportEmail}.` : undefined, siteConfig.whatsappNumber ? "WhatsApp using the button on any page." : undefined, address ? `Post: ${address}.` : undefined].filter(Boolean).join(" ") ||
            "Use the contact page.",
        ],
      },
    ],
  },

  privacy: {
    slug: "privacy",
    title: "Privacy policy",
    // 2 Dec 2026: database host changed from Neon (US) to Supabase (Mumbai). 3 Dec 2026: sign-in and processors follow the code.
    // O-R3: Microsoft Clarity and PostHog added to the processors.
    updated: ANALYTICS_TOOLS_UPDATED,
    intro:
      "What we collect, why we collect it, who else sees it, where it is stored, how long we keep it, and how to make us delete it. Written to be read.",
    sections: [
      {
        heading: "Who is responsible for your data",
        paragraphs: [
          `${company}, trading as OUTLYY, decides how and why your personal data is used, which makes us the controller.${atAddress}`,
          grievance
            ? `Questions, requests and complaints about your data go to ${grievance}. They are our data-protection and grievance contact for the purposes of the UAE Personal Data Protection Law and India's Digital Personal Data Protection Act 2023, and they answer within 30 days.`
            : "Questions, requests and complaints about your data go to our support address.",
        ],
      },
      {
        heading: "What we collect",
        paragraphs: [
          "When you send an enquiry: your name, phone number, email address, travel dates, number and type of travellers, hotel or pickup area, any dietary preference, any special request you type, your budget band, and the experiences you were looking at.",
          // The phone-code sentence appears only while SMS_OTP_ENABLED is on (SMS_CODES_ON).
          `When you sign in: your email address, plus the one-time code we email you or, if you use Google, your Google account ID.${SMS_CODES_ON ? " If you sign in with a phone code instead: your phone number and the code we send you by SMS." : ""} We also keep the profile and preferences you choose to save.`,
          "Automatically: pages viewed, searches and filters used, the approximate country your request came from, a shortened one-way fingerprint of your IP address, your browser's user-agent string, and the identifiers described in our cookie policy, including the advertising click identifiers (for example from Google or Meta) that were attached to the link you arrived on.",
        ],
        bullets: [
          "Card details are entered on Stripe's payment page, not on this site",
          "We do not ask for passport or Emirates ID details unless a specific operator requires them for your booking, and then only for that booking",
          "We do not knowingly collect data about children; traveller counts by age band are not the same as a child's identity",
        ],
        links: [{ text: "our cookie policy", href: "/cookies" }],
      },
      {
        heading: "Why we use it, and on what basis",
        paragraphs: [
          "To answer your enquiry, check availability with the operator, confirm your booking, send confirmations and trip messages, and support you when something goes wrong. This is necessary to take steps at your request and to perform our contract with you.",
          "To meet tax and accounting obligations. UAE VAT records in particular, which is a legal obligation.",
          "To keep the site secure, prevent spam and abuse, and measure how well the product works. This is our legitimate interest, balanced against your privacy: security data is minimised and analytics identifiers are not used to build a profile for sale.",
          "To send marketing messages, and to message you on WhatsApp, both only with your consent, which you can withdraw at any time without affecting the service you have already booked.",
        ],
      },
      {
        heading: "Dietary, medical and accessibility information",
        paragraphs: [
          "A dietary preference or a medical or mobility note can reveal something sensitive about you. We ask for it only so the operator can act on it, we pass it only to the operator delivering your experience, and we use it for nothing else. If you would rather not type it here, tell us on WhatsApp or leave it out and we will ask the operator generically.",
        ],
      },
      {
        heading: "Who else sees your data",
        paragraphs: [
          "The operator delivering your experience receives what they need to deliver it: traveller names, counts, pickup point, date and time, and any requirement you told us about.",
          "The companies that run our technology see data only as part of running it, under contract, and may not use it for their own purposes.",
        ],
        bullets: [
          "Vercel, website and application hosting (Mumbai, India region)",
          "Supabase, database hosting (Mumbai, India region), and the accounts behind email and Google sign-in",
          "Resend, transactional email delivery, including sign-in codes",
          // MSG91 receives nothing while SMS codes are off (SMS_OTP_ENABLED); it is listed again when they are on.
          ...(SMS_CODES_ON ? ["MSG91, delivery of sign-in codes by SMS"] : []),
          "Google, sign-in with Google if you choose it: Google confirms your email address and account ID to us",
          "Cloudflare, a bot check (Turnstile) on the sign-in page before we email you a code; Cloudflare sees your IP address and the browser running the check",
          // Consent Mode (src/lib/google-tag.ts): the tag loads denied and sends only cookieless pings until consent.
          "Google, website analytics (Google Analytics 4): until you accept measurement cookies, Google gets only cookieless pings with no device identifier; after you accept, it may set its cookies",
          // Analytics plan O3 and O4: both load only after measurement consent (src/components/analytics).
          "Microsoft, recordings and heatmaps of how our public pages are used (Microsoft Clarity), only if you accept measurement cookies; what you type and the personal details we show you are hidden from the recordings",
          "PostHog, product analytics hosted in the EU, only if you accept measurement cookies",
          "Pexels, stock photography shown on the site (no personal data is sent to them)",
          "Our WhatsApp messaging provider, named here before we switch WhatsApp messaging on",
          "Stripe, payment processing for online bookings",
        ],
      },
      {
        heading: "Where your data is stored, and who reaches it",
        paragraphs: [
          "Our website and our database both run in Mumbai, India, and some of the providers above, such as Google and Microsoft, process data in the United States. That means your data is transferred outside the UAE and, for European visitors, outside the EEA. We rely on our contracts with those providers, which include the standard data-protection terms they publish, to keep the same protections travelling with the data.",
          "Our staff in the United Arab Emirates and in India access customer data to answer enquiries and deliver bookings. Access requires an individual account with two-factor authentication, is limited to what a role needs, and every action on a customer record is written to an audit log.",
        ],
      },
      {
        heading: "WhatsApp, email and marketing",
        paragraphs: [
          "Messages about an enquiry or a booking you made, confirmations, day-of details, changes, are service messages, sent because you asked us for something.",
          "Marketing messages are separate and require you to opt in. Replying STOP, or turning the setting off in your account, ends them; we action it immediately and it does not affect your existing bookings.",
          "WhatsApp messages are carried by Meta's WhatsApp Business Platform. Meta processes them under its own terms; we send the minimum needed to answer you.",
          "We do not sell your phone number, email address or any other personal data.",
        ],
      },
      {
        heading: "How long we keep it",
        paragraphs: [
          "Enquiries that never became bookings, and anything we classified as spam: 24 months, then deleted.",
          "Bookings, invoices and payment records: seven years, because tax and accounting law requires it. If you ask us to delete your data before then, we remove the personal details and keep the financial record with your identity stripped out.",
          "Message logs and analytics events: 24 months. Records of the consents you gave: for as long as you could raise a complaint about a message we sent. Our internal audit log is kept as the security record.",
        ],
      },
      {
        heading: "Your rights",
        paragraphs: [
          "You can ask us for a copy of everything we hold about you, correct it, ask us to delete it, object to us using it for marketing or analytics, or ask us to restrict how we use it. Signed-in customers can export their data and request deletion from Profile settings; everyone else can ask us by email.",
          grievance
            ? `Send requests to ${grievance}. We answer within 30 days. If you are not satisfied, you may complain to the UAE Data Office, or, if you are in India, to the Data Protection Board of India, or to your local data-protection authority.`
            : "Send requests to our support address. We answer within 30 days.",
          "A deletion request removes your personal details from our systems. Financial records required by law are retained with your identity replaced by an irreversible marker, and entries in our append-only audit and consent logs are kept because they are the evidence that we handled your data correctly.",
        ],
        links: [{ text: "Profile settings", href: "/account/profile" }],
      },
      {
        heading: "Security",
        paragraphs: [
          "Data is encrypted in transit and at rest. Staff accounts require two-factor authentication and are rate-limited and locked after repeated failures. Sensitive fields are masked from staff who do not need them, IP addresses are stored only as a one-way hash, and every change to a customer record is written to an immutable audit log.",
          "No system is perfect. If a breach affects your data and is likely to put you at risk, we will tell you and the relevant regulator, as the law requires.",
        ],
      },
      {
        heading: "Cookies",
        paragraphs: ["Our cookie policy explains every cookie and identifier we set, and how to refuse the non-essential ones."],
        links: [{ text: "Our cookie policy", href: "/cookies" }],
      },
      {
        heading: "Changes",
        paragraphs: [
          `We update this policy when what we do changes. The date at the top is the last change. Material changes are announced on the site before they take effect.${supportEmail ? ` Questions: ${supportEmail}.` : ""}`,
        ],
      },
    ],
  },

  cookies: {
    slug: "cookies",
    title: "Cookie policy",
    updated: ANALYTICS_TOOLS_UPDATED,
    intro: "Every cookie and browser identifier this site sets, what it is for, how long it lasts, and how to refuse the ones that are not essential.",
    sections: [
      {
        heading: "Strictly necessary",
        paragraphs: ["These make the site work. They cannot be switched off and they are not used for advertising."],
        // Every first-party cookie the code sets without asking, by the name the deployed site uses. `__Host-` names:
        // the setters use the prefix whenever APP_ENV is not "development" and emit Secure, Path=/ and no Domain, so
        // the prefix's rules are met (customer-session.ts, session.ts, oauth-cookie.ts, email-start-cookie.ts).
        // Lifetimes come from the setters; `legal.test.ts` pins each row and checks no `*_COOKIE` constant is missing.
        table: [
          {
            name: "__Host-outlyy_customer_session",
            purpose: "keeps you signed in to your account; a random token, nothing else",
            lifetime: "30 days, or until you sign out",
          },
          { name: "outlyy_customer", purpose: "a flag that tells the site to show account links; no personal data", lifetime: "same as the sign-in cookie" },
          {
            name: "__Host-outlyy_email_start",
            purpose: "used only while you sign in with an email code, to check the code is entered in the browser that asked for it; holds a one-way hash of your email address, never the address",
            lifetime: "15 minutes, deleted once you are signed in",
          },
          {
            name: "__Host-outlyy_oauth",
            purpose: "used only while you sign in with Google, to check that Google's reply belongs to the sign-in you started",
            lifetime: "10 minutes, deleted when you come back from Google",
          },
          {
            name: "__Host-outlyy_guest_session",
            purpose: "links your checkout to this browser when you book tickets online without an account; a random token, nothing else",
            lifetime: "24 hours",
          },
          {
            name: "__Host-outlyy_ticket_access",
            purpose: "lets this browser open the tickets and booking status of an order you paid for or recovered; holds no order details",
            // 12 hours from a ticket link; up to 24 from checkout (checkoutGrantMs, capped by checkoutGrantMaxMs).
            lifetime: "up to 24 hours",
          },
          { name: "outlyy_inquiry_receipt", purpose: "lets the confirmation page check that your enquiry reached us", lifetime: "24 hours" },
          {
            name: "outlyy_ccy",
            purpose: "the currency prices are shown in (rupees, dirhams or US dollars), first set from the country your visit comes from, then from your own choice",
            lifetime: "1 year",
          },
          { name: "__Host-outlyy_admin_session", purpose: "staff sign-in only", lifetime: "8 hours" },
          { name: "outlyy_admin_pending", purpose: "staff sign-in only, between the password and the second step", lifetime: "10 minutes" },
          { name: "outlyy_consent", purpose: "the cookie choice you made on this banner, so we do not ask again", lifetime: "6 months" },
          {
            name: "Local storage",
            purpose:
              "your cart, saved list, comparison tray, recent searches and currency choice, stored in your browser, never sent to us except when you submit an enquiry",
          },
        ],
      },
      {
        heading: "Measurement and attribution",
        paragraphs: [
          "These tell us which pages lead to enquiries so we can fix the ones that do not. Most are first-party, set by this site, and we do not sell what any of them record.",
          "Three tools are not ours, and they run only if you accept measurement. Google Analytics 4 receives your IP address (truncated before storage), the pages you view and a random device identifier. Microsoft Clarity records how our public pages are used, such as clicks and scrolling, so we can see where people get stuck. It never runs on checkout, your account or your booking pages. PostHog, hosted in the EU, receives the pages you view, the links and buttons you click on our public pages, and events we count ourselves, such as searches and enquiries. Each acts as our processor. Google and Microsoft are in the United States, so the transfer note in our privacy policy applies. Advertising personalisation and data sharing with Google Ads stay switched off unless you also accept the advertising category.",
          "Clarity's session recordings hide what you type and the personal details we show back to you, so a recording never shows your name, email address or phone number.",
          "If you sign in, Google Analytics and PostHog also get your account ID, a random code with no name or contact details in it, so your visits on different devices count as one. They stop getting it when you sign out or turn measurement off.",
          "None of them are set until you agree. Before you choose, and if you choose no, they are not written at all and our own analytics sends nothing. The Google tag still loads, but it sets no cookies and sends Google only cookieless pings with no device identifier. Clarity and PostHog do not load at all. Measurement and advertising attribution can be accepted separately.",
        ],
        // Each row is one line of the earlier bullet list, split at its separators; `legal.test.ts` pins the lines.
        table: [
          { name: "outlyy_sid", purpose: "groups your page views into one visit", lifetime: "30 minutes" },
          { name: "outlyy_aid", purpose: "a random identifier that lets us count returning visits", lifetime: "1 year" },
          {
            name: "outlyy_attr",
            purpose: "remembers how you first reached us (search, ad, referral) including advertising click identifiers such as gclid or fbclid",
            lifetime: "1 year",
          },
          { name: "outlyy_auth_evt", purpose: "notes that you have just signed in or created an account, so that sign-in is counted once", lifetime: "2 minutes" },
          {
            name: "_ga, _ga_<id>",
            purpose: "set by Google Analytics to count visits and distinguish one device from another",
            lifetime: "up to 2 years",
            note: "These are Google's cookies, not ours.",
          },
          {
            name: "_clck, _clsk",
            purpose: "set by Microsoft Clarity to recognise a returning browser and to group one visit's pages into a session",
            lifetime: "1 year (_clck), 1 day (_clsk)",
            note: "These are Microsoft's cookies, not ours. Microsoft may also set a cookie called CLID on its own clarity.ms domain.",
          },
          {
            name: "ph_<project key>_posthog and other ph_ entries",
            purpose: "kept by PostHog in your browser's storage, not as cookies: a random identifier and the current visit",
            lifetime: "until you turn measurement off or clear this site's data",
            note: "This is PostHog's storage, not ours.",
          },
          {
            name: "outlyy_uid",
            purpose: "your account ID, kept in your browser's storage only while you are signed in, so Google Analytics and PostHog can tell your visits belong to one account",
            lifetime: "until you sign out or turn measurement off",
          },
        ],
        links: [{ text: "our privacy policy", href: "/privacy" }],
      },
      {
        heading: "Advertising",
        paragraphs: [
          "We load no advertising pixels, no Meta Pixel, no Google Ads remarketing tag. The only advertising-adjacent signal is Google Analytics' own advertising features, and those are held off by Google Consent Mode unless you accept the advertising category. Accept measurement only and Google is told, in its own protocol, that advertising storage is denied.",
          "Microsoft Clarity always runs with its advertising cookie blocked. We tell Clarity that advertising consent is denied, whatever you choose, so it does not set Microsoft's advertising cookie.",
          "If we ever add a real advertising pixel it will be listed here by name before it loads, and it will load only after you agree.",
        ],
      },
      {
        heading: "How to refuse or change your mind",
        paragraphs: [
          "The banner on your first visit has Reject all next to Accept all, and a Choose option for picking one category and not the other. Refusing changes nothing about what you can see or do here.",
          "To change the decision later, use the Cookie settings link at the bottom of any page. Withdrawing consent deletes the cookies and browser storage in the category you turned off straight away, without a page reload, and stops Clarity and PostHog.",
          "Your browser also offers a blanket block on cookies; the strictly necessary ones above are then unavailable and sign-in will not work.",
        ],
      },
    ],
  },

  "data-rights": {
    slug: "data-rights",
    title: "Your data rights & how to complain",
    updated: UPDATED,
    intro: "How to see your data, correct it, delete it, stop messages, and escalate if we get it wrong.",
    sections: [
      {
        heading: "Who to contact",
        paragraphs: [
          grievance
            ? `${grievance} handles data-protection requests and grievances for ${company}. This is the Grievance Officer contact required by India's Digital Personal Data Protection Act 2023 and the data-protection contact required by the UAE Personal Data Protection Law.${atAddress}`
            : `Requests go to ${supportEmail ?? "our support address"}.${atAddress}`,
        ],
      },
      {
        heading: "What you can ask for",
        paragraphs: ["Any of the following, free of charge, by email or from your account:"],
        bullets: [
          "A copy of the personal data we hold about you (signed-in customers can export it instantly from Profile settings)",
          "Correction of anything wrong",
          "Deletion of your personal data, we anonymise financial records we must keep by law",
          "An end to marketing messages, or to WhatsApp messaging",
          "An explanation of how we used your data, and objection to analytics",
        ],
        links: [{ text: "Profile settings", href: "/account/profile" }],
      },
      {
        heading: "How long we take",
        paragraphs: [
          "We acknowledge a request as soon as we see it and complete it within 30 days. If a request is complex and needs longer, we tell you why and when it will be done.",
          "We may ask you to confirm the phone number or email on the account before we act, so that nobody else can request your data.",
        ],
      },
      {
        heading: "If you are not satisfied",
        paragraphs: [
          "Tell us first, most problems are a misunderstanding we can fix the same day. If you are still unhappy, you can complain to the UAE Data Office; if you are in India, to the Data Protection Board of India; if you are in the EEA or the UK, to your national data-protection authority.",
          "Consumer complaints about a booking (rather than about data) can be raised with the Dubai Department of Economy and Tourism after you have given us a chance to put it right.",
        ],
      },
    ],
  },

  disclaimer: {
    slug: "disclaimer",
    title: "Disclaimer",
    updated: PAYMENT_WORDING_UPDATED,
    intro: "What the information on this site is, and what it is not.",
    sections: [
      {
        heading: "Experiences are delivered by licensed operators",
        paragraphs: [
          `${company} sells these experiences in its own name and remains responsible to you for your booking. The activity itself, the vehicle, the vessel, the guide, the venue, is delivered by a licensed operator, and their on-site safety rules and conduct are theirs. We tell you who is operating an experience when we confirm it.`,
        ],
      },
      {
        heading: "Prices and availability",
        paragraphs: [
          "For tickets you book online, the price and date shown at checkout are the ones you pay for. For experiences we check first, listing prices and availability are our best current information from operators, not a quotation; the price and date become binding only in the written confirmation we send you.",
        ],
      },
      {
        heading: "Descriptions, photographs and third-party names",
        paragraphs: [
          "Descriptions are written from operator material and our own checks. Photographs are licensed stock, supplied by the operator, or our own, and are illustrative of the experience rather than of a specific departure, vehicle or seat.",
          "Third-party names, venue names and logos are the property of their owners. Their appearance here identifies the place or the operator and does not imply a partnership or endorsement unless we say so in writing.",
        ],
      },
      {
        heading: "Travel, health and documents",
        paragraphs: [
          "You are responsible for your visas, travel insurance, and your fitness to take part in an activity. Where an experience carries an age, height, weight, pregnancy or medical restriction, it is stated on the listing, please read it before you book.",
          "Nothing on this site is medical, legal, immigration or financial advice.",
        ],
      },
    ],
  },
} satisfies Record<string, LegalPage>;

/** The slugs with a page. Indexing by one of them gives a LegalPage, never undefined (noUncheckedIndexedAccess). */
export type LegalSlug = keyof typeof pages;
export const legalPages: Record<string, LegalPage> & Record<LegalSlug, LegalPage> = pages;
