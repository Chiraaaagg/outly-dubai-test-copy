import "server-only";
import { z } from "zod";
import { stripeConfigProblems, stripeDeskOnlyRailsProblem } from "../payments/stripe/stripe.config";
import { traveldeskConfigProblems } from "../suppliers/traveldesk/traveldesk.config";
import { crmConfigFrom, crmConfigProblems, crmScopeProblems } from "../crm/crm.config";
import { crmReturnProblems } from "../crm/crm.return.config";
import { keyRingProblems } from "./crypto";
import { log } from "./logger";
import { type StorefrontCspMode, storefrontCspMode } from "@/lib/csp-mode";

/**
 * Environment — validated once, read everywhere through `env()`.
 *
 * Rules (docs/backend/13-security.md §9, 14-deployment.md §1):
 *  - Only variables the Inquiry Mode backend genuinely reads are declared here.
 *    Deferred integrations (Rathin, Razorpay API, BSP, Meta, PostHog, Redis)
 *    are declared optional so their absence selects the log/mock adapter and
 *    never blocks boot.
 *  - Secrets are asserted present at boot in production (`assertBootEnv`) so a
 *    misconfigured deploy fails loudly, not at the first customer request.
 *  - Nothing here is ever logged. `logger.ts` redacts these keys by name.
 */

const bool = z
  .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0"), z.literal("")])
  .optional()
  .transform((v) => v === "true" || v === "1");

/** Release switches already warned about, so a bad value is logged once per process. */
const warnedSwitches = new Set<string>();

/**
 * Strict flag for release switches: only the exact string "true" turns it on.
 * Unset, empty or "false" ⇒ false. Any other value ("1", "yes", "TRUE") is
 * also false, with a one-time warning: a typo closes the switch, never the
 * whole app (review CR-12).
 */
const strictBool = (name: string) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === "true") return true;
      if (v !== undefined && v !== "" && v !== "false" && !warnedSwitches.has(name)) {
        warnedSwitches.add(name);
        log.warn("env.release_switch_invalid", { variable: name, expected: "true or false", treatedAs: false });
      }
      return false;
    });

/** `FISCAL_DOCUMENTS_START_AT`: a full ISO 8601 time with a zone, else null (fail closed, A12). */
export function parseFiscalStartAt(v: string | undefined): Date | null {
  const t = v?.trim();
  const m = t ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(t) : null;
  if (!t || !m) return null;
  // Review 109c N10: an impossible date or time ("2027-02-30", "25:00") is refused, never rolled over.
  const [, ys, mos, ds, hs, mis, ses = "0", , ohs = "0", oms = "0"] = m;
  if (ys === undefined || mos === undefined || ds === undefined || hs === undefined || mis === undefined) return null;
  const [y, mo, d, h, mi, se, oh, om] = [Number(ys), Number(mos), Number(ds), Number(hs), Number(mis), Number(ses), Number(ohs), Number(oms)] as const;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59 || se > 59 || oh > 14 || om > 59) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** `FISCAL_ACCOUNTANT_EMAIL`: one plain address, else null (the monthly export is off, C-P4). */
export function parseAccountantEmail(v: string | undefined): string | null {
  const t = v?.trim().toLowerCase();
  return t && t.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/.test(t) ? t : null;
}

/** Tri-state flag: unset/empty ⇒ `undefined` (no override), otherwise a boolean. */
const optionalBool = z
  .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0"), z.literal("")])
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : v === "true" || v === "1"));

const int = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? def : Number.parseInt(v, 10)))
    .pipe(z.number().int().nonnegative());

const optionalStr = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v.trim()));

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Set by Vercel on every deployment ("production", "preview", "development"); unset elsewhere. */
  VERCEL_ENV: optionalStr,
  NEXT_PUBLIC_SITE_URL: z.string().url().default("http://localhost:3000"),
  /** Extra origins allowed to send cookie-authenticated mutations (comma-separated), e.g. a staging host. */
  APP_ALLOWED_ORIGINS: csv,
  NEXT_PUBLIC_WHATSAPP_NUMBER: optionalStr,
  NEXT_PUBLIC_SUPPORT_EMAIL: optionalStr,

  // Database
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: optionalStr,

  // Auth — admin + agents (§13.2.2) and customer phone OTP (§13.2.1, impl/customer-auth-contract.md)
  AUTH_JWT_SECRET: z.string().min(32),
  AUTH_COOKIE_SECRET: z.string().min(32),
  TOTP_ENCRYPTION_KEY: optionalStr,
  // TEMPORARY (recheck P3-2): the AUTH_JWT_SECRET value the old code derived the TOTP key from.
  // Lets each admin's secret be re-wrapped under TOTP_ENCRYPTION_KEY at their next sign-in. Remove once all have signed in.
  TOTP_LEGACY_ENCRYPTION_SECRET: optionalStr,
  ADMIN_BOOTSTRAP_EMAIL: optionalStr,
  ADMIN_BOOTSTRAP_PASSWORD: optionalStr,
  AUTH_ADMIN_SESSION_HOURS: int(8),
  AUTH_CUSTOMER_SESSION_DAYS: int(30),
  OTP_TTL_SECONDS: int(300),
  OTP_MAX_ATTEMPTS: int(5),
  OTP_RATE_LIMIT_PER_PHONE_PER_15MIN: int(3),
  OTP_RATE_LIMIT_PER_IP_PER_HOUR: int(10),

  // Customer sign-in on Supabase Auth (Group B, side-session plan 92; owner answers 91).
  // Supabase Auth proves identity server to server; OUTLYY keeps the account and the session.
  // No NEXT_PUBLIC_SUPABASE_* and no Supabase secret / service-role key: the browser never calls Supabase.
  /**
   * Master switch for the Supabase sign-in (email code and Google). Only
   * "true" turns it on; default off everywhere. While off, every new auth
   * route answers NOT_CONFIGURED and the hooks answer 404.
   */
  CUSTOMER_SUPABASE_AUTH_ENABLED: strictBool("CUSTOMER_SUPABASE_AUTH_ENABLED"),
  /**
   * Shows "Continue with Google" (owner Q12; the own-callback flow, Q-B1).
   * Needs the master switch and the two GOOGLE_OAUTH_* values. Default off;
   * set only after the Google client and the Supabase Google provider are
   * configured and tested.
   */
  CUSTOMER_OAUTH_ENABLED: strictBool("CUSTOMER_OAUTH_ENABLED"),
  /**
   * Links a Supabase sign-in to an existing phone-only account when Supabase
   * confirmed the same phone (owner Q9). Off until the Send SMS hook batch
   * ships (review 103 finding 4): even when on, it needs a `phone` identity on
   * the Supabase user and a phone sign-in our own start route began in the
   * last 10 minutes. Only "true" turns it on; default off everywhere.
   */
  CUSTOMER_PHONE_LINK_ENABLED: strictBool("CUSTOMER_PHONE_LINK_ENABLED"),
  /**
   * Safety valve for the signup claim (re-review 103c D1). Off: the Before
   * User Created hook lets an email user be created only when Supabase hands
   * it the signup claim our start route sent in `/otp` `data`. On: the claim
   * is not compared, but the hook still needs a live, unexpired intent of ours
   * for that address created in the last 2 minutes (a Turnstile-gated start)
   * and still spends that intent's single creation, so a direct `/signup`
   * with no start of ours stays refused. Turn on only if Supabase is found not
   * to pass the claim (staff alert `signup_claim_missing`). Only "true" turns
   * it on; default off everywhere.
   */
  CUSTOMER_SIGNUP_CLAIM_RELAXED: strictBool("CUSTOMER_SIGNUP_CLAIM_RELAXED"),
  /**
   * Owner-only pilot (owner decision, production proof). Comma-separated
   * email addresses; empty (the default) means no pilot. When set: the email
   * code start route sends codes only to these addresses (any other address
   * gets the same answer as a sent code, and nothing is sent), Google sign-in
   * starts only from `/login?pilot=1` and its callback refuses any Google
   * email not in the list before an account is created or linked, and /login
   * shows the email and Google options only with `?pilot=1`. Compared trimmed
   * and lower-cased.
   */
  CUSTOMER_AUTH_PILOT_EMAILS: csv,
  /** `https://<project>.supabase.co`: the Auth base URL and the JWT issuer host. Server only. */
  SUPABASE_URL: optionalStr,
  /** The project's publishable key (public by design), sent as `apikey` on Auth calls. Server only all the same. */
  SUPABASE_PUBLISHABLE_KEY: optionalStr,
  /** Send Email hook secret (`v1,whsec_…`, generated in the Supabase dashboard). Secret. */
  SUPABASE_AUTH_SEND_EMAIL_HOOK_SECRET: optionalStr,
  /** Before User Created hook secret (`v1,whsec_…`). Secret. */
  SUPABASE_AUTH_BEFORE_USER_CREATED_HOOK_SECRET: optionalStr,
  /** Google OAuth web client id (Google Cloud → Google Auth Platform → Clients). Also pasted into Supabase → Google provider. */
  GOOGLE_OAUTH_CLIENT_ID: optionalStr,
  /** Google OAuth web client secret. Secret; server only. Used for our own code exchange on outlyy.com (owner Q-B1). */
  GOOGLE_OAUTH_CLIENT_SECRET: optionalStr,
  /** Cloudflare Turnstile site key for /login (public by design). Unset: no widget, and in production no email code option. */
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalStr,
  /**
   * Resend volume alert (owner Q-B6, free tier). Caps of the Resend plan in
   * emails per UTC day and per calendar month (defaults: the free tier, 100
   * and 3,000), and the share of a cap at which staff are alerted.
   */
  EMAIL_DAILY_SEND_CAP: int(100),
  EMAIL_MONTHLY_SEND_CAP: int(3000),
  EMAIL_VOLUME_ALERT_PERCENT: int(80),

  // SMS — OTP delivery port. `log` writes the code to the server log in non-production only;
  // `msg91` needs every MSG91_* value below (DLT-registered OTP template);
  // `msg91_widget` needs MSG91_AUTH_KEY plus the two NEXT_PUBLIC_MSG91_WIDGET_* values
  // and carries no DLT template of its own — MSG91 owns the template and the code.
  SMS_PROVIDER: z.enum(["log", "msg91", "msg91_widget"]).default("log"),
  /**
   * Master switch for SMS codes through MSG91 (security audit L10; owner
   * decision: off for now). Only "true" turns it on; default off everywhere.
   * While off, `SMS_PROVIDER=msg91` and `msg91_widget` send nothing: the SMS
   * registry reports `sms_off`, the phone code routes answer NOT_CONFIGURED,
   * /login hides the phone option, checkout and booking recovery use the
   * email code, the browser never loads the MSG91 widget (next.config.mjs
   * inlines this as NEXT_PUBLIC_SMS_OTP_ENABLED) and the storefront CSP drops
   * the MSG91 and hCaptcha hosts. `SMS_PROVIDER=log` (development and tests)
   * is unaffected: it never sends an SMS. Shared meaning in
   * src/lib/sms-otp-switch.mjs. Needs a redeploy to change, like every env value.
   */
  SMS_OTP_ENABLED: strictBool("SMS_OTP_ENABLED"),
  MSG91_AUTH_KEY: optionalStr,
  MSG91_SENDER_ID: optionalStr,
  MSG91_TEMPLATE_ID_OTP: optionalStr,
  MSG91_DLT_ENTITY_ID: optionalStr,
  /// Widget id and client token are public by design: they ship in the page's JS.
  /// They are safe to expose ONLY while the widget's domain allowlist is set in
  /// the MSG91 dashboard — without it, anyone can replay them and spend your credits.
  NEXT_PUBLIC_MSG91_WIDGET_ID: optionalStr,
  NEXT_PUBLIC_MSG91_WIDGET_TOKEN: optionalStr,

  // Email — Resend (ACTIVE, narrow scope). Absent key → log adapter.
  RESEND_API_KEY: optionalStr,
  EMAIL_FROM_TRANSACTIONAL: optionalStr,
  EMAIL_REPLY_TO: optionalStr,
  /**
   * Post-payment batch A8: the signing secret of the Resend delivery webhook
   * (`whsec_…`, from the Resend dashboard). Unset: `/api/webhooks/resend`
   * answers 503 and reads nothing, and no row is ever marked delivered.
   */
  RESEND_WEBHOOK_SECRET: optionalStr,
  /** Preflight audit name (§18 §1.3); `OPS_ALERT_EMAIL` accepted as alias. */
  EMAIL_OPS_ALERT_TO: csv,
  OPS_ALERT_EMAIL: csv,
  /**
   * Doc 30 N2 (owner decisions D15, D16): the owner's address for the alert
   * sent on every one-person instant activation, bulk run, class switch-on and
   * (owner decision, 3 December 2026) supplier limit raise.
   * An environment value, never an admin setting, so the acting administrator
   * cannot change it from the console. Unset: the one-person path is off and
   * those operations keep the two-person rule.
   */
  OWNER_ALERT_EMAIL: optionalStr,
  EMAIL_CATCH_ALL: optionalStr,
  /** Non-production recipient allowlist — the guard that stops staging messaging real customers. */
  NOTIFICATION_RECIPIENT_ALLOWLIST: csv,
  NOTIFY_ALLOWLIST: csv,

  // WhatsApp — click-to-chat needs nothing; the BSP adapter is DEFERRED.
  WHATSAPP_PROVIDER: z.enum(["log", "cloud_api"]).default("log"),
  WHATSAPP_API_BASE_URL: optionalStr,
  WHATSAPP_API_TOKEN: optionalStr,
  WHATSAPP_PHONE_NUMBER_ID: optionalStr,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: optionalStr,
  WHATSAPP_WEBHOOK_SECRET: optionalStr,
  WHATSAPP_TEMPLATE_INQUIRY_ACK: z.string().default("inquiry_ack_v1"),
  WHATSAPP_TEMPLATE_INQUIRY_FOLLOWUP: z.string().default("inquiry_followup_v1"),
  WHATSAPP_TEMPLATE_INQUIRY_OPS_ALERT: z.string().default("inquiry_ops_alert_v1"),
  WHATSAPP_OPS_ALERT_NUMBER: optionalStr,

  // Analytics destinations — all DEFERRED; our own collector is the source of truth.
  NEXT_PUBLIC_META_PIXEL_ID: optionalStr,
  META_DATASET_ID: optionalStr,
  META_CAPI_ACCESS_TOKEN: optionalStr,
  META_CAPI_TEST_EVENT_CODE: optionalStr,
  META_OFFLINE_EVENT_SET_ID: optionalStr,
  NEXT_PUBLIC_POSTHOG_KEY: optionalStr,
  NEXT_PUBLIC_CLARITY_ID: optionalStr,
  NEXT_PUBLIC_POSTHOG_HOST: optionalStr,
  GA4_API_SECRET: optionalStr,
  /**
   * Kill switches for the server forwarders (analytics plan batch O2). Only
   * the exact string "true" turns one on; unset, empty or anything else is
   * off. Changing one is an environment change, not a code change, but on
   * Vercel it takes effect only after a redeploy (env values are read at
   * build and boot). Off stops every send; rows keep being recorded in
   * `analytics_events` either way. Switching one on also sends the rows
   * recorded while it was off, if they are still inside the 71-hour window.
   */
  ANALYTICS_FORWARD_GA4: strictBool("ANALYTICS_FORWARD_GA4"),
  ANALYTICS_FORWARD_POSTHOG: strictBool("ANALYTICS_FORWARD_POSTHOG"),
  /** Canonical GA4 id; read through gaMeasurementId() (src/lib/ga-config.ts). */
  NEXT_PUBLIC_GA_MEASUREMENT_ID: optionalStr,
  /**
   * Google Search Console HTML-tag token, read at build time by the root
   * layout's metadata (src/lib/site-verification.ts). Fallback only: DNS TXT
   * verification is preferred.
   */
  GOOGLE_SITE_VERIFICATION: optionalStr,

  // Supplier — Rathin NOT READY (§16). Adapter selection only.
  SUPPLIER_ADAPTER_RATHIN: z.enum(["mock", "live"]).default("mock"),
  RATHIN_BASE_URL: optionalStr,
  RATHIN_CLIENT_ID: optionalStr,
  RATHIN_CLIENT_SECRET: optionalStr,
  RATHIN_AGENCY_ID: optionalStr,
  RATHIN_TIMEOUT_MS: int(8000),

  // Supplier — TravelDesk (docs/backend/21). Booking mutations need
  // TRAVELDESK_BOOKINGS_ENABLED, and in production TRAVELDESK_AGENCY_ID too
  // (travelDeskMutationRefusal). The host,
  // environment and APP_ENV pairing is validated in traveldesk.config.ts.
  SUPPLIER_ADAPTER_TRAVELDESK: z.enum(["mock", "live"]).default("mock"),
  TRAVELDESK_ENV: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["test", "production"]).optional()),
  TRAVELDESK_API_BASE_URL: optionalStr,
  TRAVELDESK_API_KEY: optionalStr,
  /** Reserve / confirm / create budget. TravelDesk requires at least 120 s. */
  TRAVELDESK_TIMEOUT_MS: int(150_000),
  /** Catalogue, availability, balance. */
  TRAVELDESK_READ_TIMEOUT_MS: int(20_000),
  /** Default off. Production mutations also need TRAVELDESK_AGENCY_ID (travelDeskMutationRefusal). Keep production TravelDesk values in Vercel's Production scope only. */
  TRAVELDESK_BOOKINGS_ENABLED: bool,
  // Pinned agency id for this environment's key (SUP-10). A different agency on /balance refuses mutations.
  TRAVELDESK_AGENCY_ID: optionalStr,
  /**
   * Environment release switch for instant activation (doc 22 B0, PRD-2).
   * While false, no product can be switched to instant fulfilment, whatever
   * its supplier mapping says. Only "true" enables it; anything else is false.
   */
  INSTANT_RELEASE_ENABLED: strictBool("INSTANT_RELEASE_ENABLED"),
  /**
   * Release switch for the guest same-browser voucher download (checkout
   * redesign batch 3, CO-02): a 24-hour `download_tickets` grant issued at
   * checkout to the guest browser that made the quote and verified the
   * order's contact. While false, no such grant is issued and none already
   * issued is honoured; documents, email links, recovery, signed-in owners
   * and staff are unaffected. Only "true" enables it; default off everywhere.
   */
  GUEST_DOWNLOAD_GRANT_ENABLED: strictBool("GUEST_DOWNLOAD_GRANT_ENABLED"),
  /**
   * Group C release switch for fiscal documents (doc 93 §1, owner answers O1,
   * O15): numbering and drawing the combined "Tax invoice / Receipt" and the
   * credit notes, their download and the invoice attachment on the payment
   * email. While false nothing is numbered, drawn, served or attached; the
   * reconciliation check still runs. Turned on only as its own live approval,
   * after the accountant's written answers (doc 93 §8B) and the seller
   * details below. Only "true" enables it; default off everywhere.
   */
  FISCAL_DOCUMENTS_ENABLED: strictBool("FISCAL_DOCUMENTS_ENABLED"),
  /**
   * Group C kill switch for the payment confirmation email (C2, doc 93 §3.1;
   * review 102): while false no PAYMENT_RECEIVED row is written and none
   * already written is sent (checked again before every send, retries
   * included). Turning it on is its own live approval. Only "true" enables
   * it; default off everywhere.
   */
  PAYMENT_RECEIVED_EMAIL_ENABLED: strictBool("PAYMENT_RECEIVED_EMAIL_ENABLED"),
  /**
   * Group C, owner answer A12 (final): the go-live start of the fiscal
   * documents, an ISO 8601 time with a zone ("2027-01-15T00:00:00+04:00").
   * Only captures booked at or after it get an invoice number; earlier
   * payments were tests and are never backfilled, credited or reconciled.
   * Required while FISCAL_DOCUMENTS_ENABLED is on: unset or invalid means
   * nothing is issued (fail closed) and the boot check says so.
   */
  FISCAL_DOCUMENTS_START_AT: z
    .string()
    .optional()
    .transform((v) => parseFiscalStartAt(v)),
  /**
   * Group C, owner decision R5 (28 Nov 2026): the moment invoice emails may
   * start, an ISO time with a zone; set it to the moment
   * FISCAL_DOCUMENTS_ENABLED is switched on. Only captures booked at or after
   * it get the invoice by email (the follow-up invoice email, 7-day rule, and
   * the attachment on the payment email); the backlog numbered at switch-on is
   * download-only, never emailed. Unset or invalid: no invoice is emailed at
   * all (fail closed).
   */
  FISCAL_EMAIL_FROM_AT: z
    .string()
    .optional()
    .transform((v) => parseFiscalStartAt(v)),
  /**
   * Group C, owner decision C-P4: the accountant's address for the monthly
   * CSV of the fiscal documents, sent on the 1st (Dubai) for the previous
   * month. Empty or not an address: the export is off.
   */
  FISCAL_ACCOUNTANT_EMAIL: z
    .string()
    .optional()
    .transform((v) => parseAccountantEmail(v)),
  /** Stable key of the issuing legal entity for the fiscal series (doc 93 §1.4). */
  FISCAL_LEGAL_ENTITY: z
    .string()
    .optional()
    .transform((v) => (v && /^[a-z][a-z0-9_]{1,62}$/.test(v.trim()) ? v.trim() : "hpd_tourism")),
  /**
   * Seller block of the fiscal documents (inputs I1–I4, `97-invoice-inputs-checklist.md`).
   * Server-only on purpose: set from the VAT certificate when the owner supplies
   * it, never guessed. While any of name, TRN or address is unset the documents
   * print bracketed placeholders, and a production document is refused.
   */
  FISCAL_SELLER_LEGAL_NAME: optionalStr,
  FISCAL_SELLER_TRN: optionalStr,
  FISCAL_SELLER_ADDRESS: optionalStr,
  FISCAL_SELLER_LICENCE: optionalStr,
  /**
   * Staff Desk release switch (doc 31 §2.20). While false the Desk pages answer
   * not found, no booking file can be made and no payment taken. Payments and
   * bookings already open finish. The pilot list in the `staff_desk.limits`
   * setting still applies when it is on. Only "true" enables it; default off
   * everywhere.
   */
  STAFF_DESK_ENABLED: strictBool("STAFF_DESK_ENABLED"),
  /**
   * Payment links of the Desk (doc 31 §2.26). While false no link can be made
   * and a press on `/pay` answers "We can't take payment right now". Needs
   * STAFF_DESK_ENABLED. Only "true" enables it; default off everywhere.
   */
  STAFF_DESK_LINKS_ENABLED: strictBool("STAFF_DESK_LINKS_ENABLED"),
  /**
   * Group C release switch for the OUTLYY-branded entry PDF (doc 93 §2.7,
   * answer 15, O12, O15): a branded file that carries the operator's own code
   * area copied unchanged, the operator's original kept downloadable. While
   * false nothing is generated or served. Turned on only as its own live
   * approval, after TravelDesk's written answer and the scan tests (§2.8 S6).
   * Only "true" enables it; default off everywhere.
   */
  BRANDED_ENTRY_PDF_ENABLED: strictBool("BRANDED_ENTRY_PDF_ENABLED"),
  /** Supplier document kinds the branded entry PDF may be made from. Tickets first (O12). */
  BRANDED_ENTRY_PDF_KINDS: z
    .string()
    .optional()
    .transform((v) =>
      (v === undefined || v.trim() === "" ? "tickets_pdf" : v)
        .split(",")
        .map((s) => s.trim())
        .filter((s): s is "tickets_pdf" | "voucher_pdf" => s === "tickets_pdf" || s === "voucher_pdf"),
    ),
  /**
   * Release switch for the scheduled booking jobs (checkout redesign batch 4,
   * review fix 4; pilot-day A10): the cron GETs of `/api/jobs/booking-tick`,
   * `/api/jobs/documents-tick` and `/api/jobs/supplier-reconcile`. While
   * false they answer `skipped` after the cron-secret check and touch no
   * data, so deploying the crons changes nothing until the owner turns this
   * on after the migrations (A8). Manual POSTs and the older crons are
   * unaffected. Only "true" enables it; default off everywhere.
   *
   * Not an emergency stop: once live, turning it off also stops webhook
   * processing, sagas, refunds and voucher downloads. Stop sales with the
   * supplier control row (`new_sales` / `all_writes`) and
   * INSTANT_RELEASE_ENABLED=false (doc 28 §7).
   */
  SCHEDULED_BOOKING_JOBS_ENABLED: strictBool("SCHEDULED_BOOKING_JOBS_ENABLED"),
  /**
   * How long that grant lives after the order-bound verification, in whole
   * hours. Default 24; any value is bounded to 1–24 where it is used
   * (`checkoutGrantMs`); an unreadable value reads as 24 rather than
   * failing the whole environment. Fixed per grant at issue; changing it
   * never extends a grant already issued.
   */
  GUEST_DOWNLOAD_GRANT_HOURS: z
    .string()
    .optional()
    .transform((v) => {
      const n = Number.parseInt((v ?? "").trim(), 10);
      return Number.isFinite(n) ? n : 24;
    }),

  // Security / abuse (§17 §9)
  /**
   * Scheduled jobs only (Vercel Cron). Never unlocks health detail or manual
   * supplier runs (SEC-8). May be unset (crons then refused), but when set it
   * must be at least 32 characters so a short, guessable value never gates the
   * scheduled jobs. A shorter value fails the environment at boot (fail closed, B4).
   */
  CRON_SECRET: optionalStr.pipe(z.string().min(32, "CRON_SECRET must be at least 32 characters").optional()),
  /** Manual supplier job runs (`requireJobSecret`). Unset ⇒ manual runs refused. */
  SUPPLIER_JOB_SECRET: optionalStr,
  /** Bearer token for the health warning texts. Unset ⇒ nobody sees them. */
  HEALTH_DETAIL_TOKEN: optionalStr,
  INTERNAL_API_KEY: optionalStr,
  TURNSTILE_SECRET_KEY: optionalStr,
  INQUIRY_MIN_SUBMIT_SECONDS: int(2),
  INQUIRY_RATE_LIMIT_PER_PHONE_PER_HOUR: int(3),
  INQUIRY_RATE_LIMIT_PER_IP_PER_HOUR: int(10),
  LOOKUP_RATE_LIMIT_PER_IP: int(5),
  LOOKUP_RATE_LIMIT_WINDOW_SECONDS: int(900),
  EVENTS_RATE_LIMIT_PER_HOUR: int(1000),
  ADMIN_LOGIN_RATE_LIMIT_PER_15MIN: int(5),

  // Ops defaults — seeded into `settings` and admin-editable thereafter (§17 §6.4)
  SLA_INQUIRY_RESPONSE_MINUTES: int(30),
  SLA_BUSINESS_HOURS_START: z.string().default("10:00"),
  SLA_BUSINESS_HOURS_END: z.string().default("18:00"),
  /** Comma-separated 0–6 (0 = Sunday). The team works Mon–Sat. */
  SLA_BUSINESS_DAYS: z.string().default("1,2,3,4,5,6"),
  SLA_TIMEZONE: z.string().default("Asia/Dubai"),
  SLA_ESCALATION_MINUTES: int(30),
  ROUTING_PREMIUM_THRESHOLD_INR: int(100000),
  ROUTING_GROUP_THRESHOLD_PAX: int(5),
  AGENT_MAX_CONCURRENT_INQUIRIES: int(15),
  FOLLOWUP_LADDER_HOURS: z.string().default("2,24,72,168"),
  PRICE_TOLERANCE_PERCENT: int(5),
  /**
   * Plausible band for the live INR-per-AED refresh (src/server/domain/fx.ts),
   * two-place decimals. Unset ⇒ 15.00–40.00. A malformed pair, or min ≥ max,
   * makes the refresh refuse to write (the stored rate then lapses to inquiry).
   */
  FX_BAND_MIN_INR_PER_AED: optionalStr,
  FX_BAND_MAX_INR_PER_AED: optionalStr,
  OPS_ALERT_WEBHOOK_URL: optionalStr,

  // Feature flags (env-level; DB `feature_flags` overrides at runtime)
  FEATURE_DESIGN_SYSTEM_PAGE: bool,
  FEATURE_MAINTENANCE_MODE: bool,
  /**
   * Storefront CSP rollout (security audit M2; docs/security/csp-storefront-plan.md):
   * `off` (default) | `report` | `enforce`. Drives whether the storefront drops
   * `'unsafe-inline'` from `script-src` for a per-request nonce + `'strict-dynamic'`
   * policy, which also turns the storefront dynamic. The proxy and the root layout
   * read the same value through `storefrontCspMode()`; see `src/lib/csp-mode.ts`.
   * Fail safe: an unrecognised value reads as `off` (with a one-time warning) rather
   * than failing the environment, so a typo can never flip the storefront into a
   * policy its HTML was not rendered for. Env changes need a redeploy on Vercel, and
   * the value must match at build and run time (the layout decides static-vs-dynamic
   * at build).
   */
  STOREFRONT_CSP_MODE: z
    .string()
    .optional()
    .transform((v): StorefrontCspMode => {
      const mode = storefrontCspMode(v);
      if (v !== undefined && v !== "" && mode === "off" && v !== "off" && !warnedSwitches.has("STOREFRONT_CSP_MODE")) {
        warnedSwitches.add("STOREFRONT_CSP_MODE");
        log.warn("env.release_switch_invalid", { variable: "STOREFRONT_CSP_MODE", expected: "off, report or enforce", treatedAs: "off" });
      }
      return mode;
    }),
  /** Optional override for customer sign-in. Unset ⇒ enabled outside production, or when a real SMS provider is configured. */
  FEATURE_CUSTOMER_AUTH: optionalBool,
  /**
   * Require a verified phone before an inquiry can be created.
   *
   * Off by default, and off in production at the time of writing, because the
   * MSG91 OTP widget cannot currently deliver an access token: its bundle
   * references an undeclared `TraceIQ` global on the verify-success path and
   * throws before our callback runs. Gating inquiries on a flow that cannot
   * complete loses every guest lead, so the gate stays shut until that is
   * fixed upstream.
   *
   * The server is the only authority here. The storefront does not read a flag
   * of its own — it submits, and opens the code step only if the API answers
   * VERIFICATION_REQUIRED. So flipping this one value changes both halves and
   * the two can never disagree.
   */
  FEATURE_VERIFIED_INQUIRIES: optionalBool,

  // Supplier documents (doc 21 §9.1, doc 22 B4): a private Supabase Storage
  // bucket reached through its S3-compatible endpoint with server-only keys.
  // Unset ⇒ no document store: documents stay pending and nothing is served.
  // `memory` is for tests and local development only and is refused in production.
  SUPPLIER_DOCS_STORE: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["memory", "supabase_s3"]).optional()),
  SUPPLIER_DOCS_S3_ENDPOINT: optionalStr,
  SUPPLIER_DOCS_S3_REGION: optionalStr,
  SUPPLIER_DOCS_S3_ACCESS_KEY_ID: optionalStr,
  SUPPLIER_DOCS_S3_SECRET_ACCESS_KEY: optionalStr,
  SUPPLIER_DOCS_BUCKET: optionalStr,
  // L13 (audit): an OPTIONAL dedicated credential pair for the PRIVATE
  // supplier-docs bucket, isolating it from the PUBLIC listing-photos bucket
  // (which keeps using SUPPLIER_DOCS_S3_*). Both unset ⇒ the private-docs store
  // falls back to the shared SUPPLIER_DOCS_S3_* pair, so behaviour is
  // byte-identical and no owner action is needed to merge. To actually get
  // isolation the owner must provision a second, bucket-scoped key pair and set
  // BOTH of these (a half-set pair is ignored; see documents/store.ts).
  S3_PRIVATE_DOCS_ACCESS_KEY_ID: optionalStr,
  S3_PRIVATE_DOCS_SECRET_ACCESS_KEY: optionalStr,

  // Listing photos copied from TravelDesk (doc 30 §3.8, N1): a PUBLIC bucket in
  // the same Supabase Storage, written with the supplier-documents S3 keys.
  // `LISTING_PHOTOS_PUBLIC_BASE_URL` is the https base the files are served
  // from (…/storage/v1/object/public/<bucket>); its host goes into
  // next.config.mjs `remotePatterns`. `TRAVELDESK_MEDIA_HOSTS` is the comma
  // list of hosts a photo may be fetched from ("*.example.com" for
  // subdomains). Any of the three unset ⇒ no photo is copied and imported
  // drafts keep a placeholder image that review refuses.
  LISTING_PHOTOS_BUCKET: optionalStr,
  LISTING_PHOTOS_PUBLIC_BASE_URL: optionalStr,
  TRAVELDESK_MEDIA_HOSTS: optionalStr,

  // Payments — Stripe (doc 22 §32.11). Hosted Checkout, so no publishable
  // key is declared. Unset ⇒ off. Mode, key, mode/APP_ENV pairing, webhook
  // secret, account id and rails are validated in
  // src/server/payments/stripe/stripe.config.ts; any problem means no Stripe
  // gateway at all (never half-configured). Values are read here as plain
  // strings so a typo refuses Stripe, never the whole app.
  /** `off` (default), `test` or `live`. */
  PAYMENTS_STRIPE: optionalStr,
  STRIPE_SECRET_KEY: optionalStr,
  STRIPE_WEBHOOK_SECRET: optionalStr,
  /** The `acct_` id the key must answer for (checked against `GET /v1/account`). */
  STRIPE_ACCOUNT_ID: optionalStr,
  /** Comma list of rails served by the one Stripe account: `aed_card`, `inr_pacb`. Default `aed_card`. */
  STRIPE_RAILS: optionalStr,
  /**
   * Comma list of rails only the staff Desk may use (doc 31 §2.27): the website's
   * own checkout refuses them. Empty (default) restricts nothing. With a malformed
   * list the website keeps `aed_card` only, so a typo never opens another rail there.
   */
  STRIPE_DESK_ONLY_RAILS: optionalStr,

  // CRM — Bitrix24 one-way push (doc 29 §5, §6.4; CRM batches C1, C2a; doc
  // 29d). Validated in src/server/crm/crm.config.ts. No portal host ⇒ nothing
  // is enqueued; a portal host without CRM_SYNC_ENABLED=true ⇒ no new subject
  // is queued (no backfill) and nothing is sent; only subjects already pushed
  // while the sync was on keep queueing. Keep production CRM values in
  // Vercel's Production scope only.
  /**
   * Release switch for CRM delivery (`/api/jobs/crm-worker`). While false the
   * worker answers `skipped` and calls nothing. Only "true" enables it;
   * default off everywhere. Not an emergency stop for anything else: checkout
   * never depends on the CRM.
   */
  CRM_SYNC_ENABLED: strictBool("CRM_SYNC_ENABLED"),
  /** `test` or `production`; production only with APP_ENV=production on Vercel's production deployment. */
  CRM_BITRIX_ENV: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["test", "production"]).optional()),
  /** Pinned portal host, e.g. `<portal>.bitrix24.in` (no scheme, path or port). */
  CRM_BITRIX_PORTAL_HOST: optionalStr,
  /** Inbound webhook of the dedicated non-admin service user (owner decision 15): its numeric user id and secret. */
  CRM_BITRIX_WEBHOOK_USER_ID: optionalStr,
  CRM_BITRIX_WEBHOOK_SECRET: optionalStr,
  /** The OUTLYY deal funnel id (never 0, the other business's funnel). */
  CRM_BITRIX_DEAL_CATEGORY_ID: optionalStr,
  /** `stage_key=C<category>:<STATUS_ID>` pairs for the 12 OUTLYY stages (crm.config.ts CRM_STAGE_KEYS). */
  CRM_BITRIX_STAGE_IDS: optionalStr,
  /** `field_key=UF_CRM_…` pairs for the 20 OUTLYY custom deal fields (crm.config.ts CRM_FIELD_KEYS). */
  CRM_BITRIX_FIELD_CODES: optionalStr,
  /** Bitrix24 user id of the Dubai sales lead who owns every new deal (decision C2-8). */
  CRM_BITRIX_DEFAULT_OWNER_ID: optionalStr,
  /** The synthetic probe's own secret (doc 29d §5.2a; SEC-8), at least 32 characters. Unset ⇒ the probe is refused. */
  CRM_PROBE_SECRET: optionalStr,
  CRM_BITRIX_TIMEOUT_MS: int(5_000),
  // Return path (CRM batch C3ab, doc 29e; src/server/crm/crm.return.config.ts). Ignored while CRM_SYNC_ENABLED
  // is not "true". Production scope only.
  /** `off` (default), `observe` or `enforce`. Any other value keeps the return path off (fail closed). */
  CRM_RETURN_PATH: optionalStr,
  /** Exactly "true": `enforce` accepts staff sales-stage moves and Bitrix24 owner changes (owner answer 3). */
  CRM_RETURN_ACCEPT: strictBool("CRM_RETURN_ACCEPT"),
  /** `bitrixUserId=outlyyStaffId` pairs, comma-separated (owner answer 4). Ids only. */
  CRM_BITRIX_STAFF_MAP: optionalStr,

  // Photography — Pexels search for any catalogue image without a curated id (src/lib/images/manifest.ts).
  PEXELS_API_KEY: optionalStr,

  SENTRY_DSN: optionalStr,
});

export type Env = z.infer<typeof schema> & {
  opsAlertEmails: string[];
  /** Names (never values) of browser-exposed variables that look like a Stripe secret; any one refuses Stripe. */
  stripePublicSecretNames: string[];
  recipientAllowlist: string[];
  followupLadderHours: number[];
  isProduction: boolean;
  isNonProduction: boolean;
};

let cached: Env | null = null;

/** `NEXT_PUBLIC_*STRIPE*SECRET*`: a Stripe secret on its way to the browser. */
function publicStripeSecretNames(): string[] {
  return Object.keys(process.env).filter((k) => /^NEXT_PUBLIC_.*STRIPE.*SECRET/i.test(k));
}

/** Lazily validated so `next build` never needs a full runtime environment. */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const e = parsed.data;
  // M1: on Vercel's production deployment, APP_ENV must be set to "production"
  // explicitly. Deciding production by APP_ENV alone (default "development")
  // means a deploy that forgets APP_ENV would silently run the production
  // environment in a relaxed, development mode. Fail fast at boot instead of
  // serving real customers with development-grade gates.
  if (e.VERCEL_ENV === "production" && e.APP_ENV !== "production") {
    throw new Error(
      'Invalid environment: VERCEL_ENV=production but APP_ENV is not "production" — ' +
        'refusing to boot in a relaxed mode on a production deployment. Set APP_ENV=production.',
    );
  }
  // Production is true when either signal says so. After the guard above the
  // two always agree on a Vercel production deploy; the OR keeps the backstop
  // if the guard is ever relaxed and covers any other host that sets only one.
  const isProduction = e.APP_ENV === "production" || e.VERCEL_ENV === "production";
  cached = {
    ...e,
    stripePublicSecretNames: publicStripeSecretNames(),
    opsAlertEmails: e.EMAIL_OPS_ALERT_TO.length ? e.EMAIL_OPS_ALERT_TO : e.OPS_ALERT_EMAIL,
    recipientAllowlist: e.NOTIFICATION_RECIPIENT_ALLOWLIST.length
      ? e.NOTIFICATION_RECIPIENT_ALLOWLIST
      : e.NOTIFY_ALLOWLIST,
    followupLadderHours: e.FOLLOWUP_LADDER_HOURS.split(",")
      .map((s) => Number.parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
    isProduction,
    isNonProduction: !isProduction,
  };
  return cached;
}

/**
 * Production boot assertions — things that must never be missing where real
 * customers exist. Called from the health check and the admin layout so a bad
 * deploy is visible within one request.
 */
export function assertBootEnv(): string[] {
  const e = env();
  const problems: string[] = [];
  if (!e.NEXT_PUBLIC_WHATSAPP_NUMBER) problems.push("NEXT_PUBLIC_WHATSAPP_NUMBER missing — click-to-chat CTAs are dead");
  if (e.isProduction) {
    if (!e.CRON_SECRET) problems.push("CRON_SECRET missing — scheduled jobs disabled");
    if (!e.RESEND_API_KEY) problems.push("RESEND_API_KEY missing — email acknowledgements will only be logged");
    if (!e.EMAIL_FROM_TRANSACTIONAL) problems.push("EMAIL_FROM_TRANSACTIONAL missing");
    if (!e.opsAlertEmails.length) problems.push("EMAIL_OPS_ALERT_TO missing — nobody is alerted to new inquiries");
    if (!e.TOTP_ENCRYPTION_KEY) problems.push("TOTP_ENCRYPTION_KEY missing — admin MFA secrets cannot be encrypted or read (no derived fallback in production)");
    // PRV-5: every purpose key ring must be set explicitly in production.
    for (const p of keyRingProblems()) problems.push(p);
    if (e.SUPPLIER_DOCS_STORE === "memory") problems.push("SUPPLIER_DOCS_STORE=memory in production — documents would not survive a restart");
  } else if (!e.recipientAllowlist.length && e.RESEND_API_KEY) {
    problems.push("Non-production with a live RESEND_API_KEY and an empty recipient allowlist — nothing will send");
  }
  // SEC-8: each secret authorises one thing. A shared value would let the cron
  // secret unlock health detail or manual supplier runs.
  if (e.CRON_SECRET && e.SUPPLIER_JOB_SECRET === e.CRON_SECRET) problems.push("SUPPLIER_JOB_SECRET equals CRON_SECRET — set a distinct value");
  if (e.CRON_SECRET && e.HEALTH_DETAIL_TOKEN === e.CRON_SECRET) problems.push("HEALTH_DETAIL_TOKEN equals CRON_SECRET — set a distinct value");
  if (e.SUPPLIER_JOB_SECRET && e.HEALTH_DETAIL_TOKEN === e.SUPPLIER_JOB_SECRET) problems.push("HEALTH_DETAIL_TOKEN equals SUPPLIER_JOB_SECRET — set a distinct value");
  if (e.CRM_PROBE_SECRET && [e.CRON_SECRET, e.SUPPLIER_JOB_SECRET, e.HEALTH_DETAIL_TOKEN].includes(e.CRM_PROBE_SECRET)) problems.push("CRM_PROBE_SECRET equals another job secret — set a distinct value");
  if (e.SUPPLIER_ADAPTER_TRAVELDESK === "live") {
    for (const p of traveldeskConfigProblems(e)) problems.push(`TravelDesk live but unusable: ${p}`);
  }
  for (const p of stripeConfigProblems(e)) problems.push(`Stripe refused: ${p}`);
  const deskRails = stripeDeskOnlyRailsProblem(e);
  if (deskRails) problems.push(`Stripe setting ignored: ${deskRails}`);
  // Group C, A12: the fiscal switch never issues without its go-live start.
  if (e.FISCAL_DOCUMENTS_ENABLED && !e.FISCAL_DOCUMENTS_START_AT) problems.push("FISCAL_DOCUMENTS_ENABLED is on but FISCAL_DOCUMENTS_START_AT is unset or not an ISO time with a zone — no invoice is issued");
  if (e.FISCAL_DOCUMENTS_ENABLED && !e.FISCAL_EMAIL_FROM_AT) problems.push("FISCAL_DOCUMENTS_ENABLED is on but FISCAL_EMAIL_FROM_AT is unset or invalid — no invoice is emailed (set it to the switch-on moment)");
  // Review 109c N7: a value that does not parse is reported even with the switch off (the reconciliation needs it).
  else if (!e.FISCAL_DOCUMENTS_START_AT && (process.env.FISCAL_DOCUMENTS_START_AT ?? "").trim()) problems.push("FISCAL_DOCUMENTS_START_AT is set but is not a valid ISO time with a zone — the refund reconciliation stays idle");
  if (e.CRM_SYNC_ENABLED) {
    for (const p of crmConfigProblems(e)) problems.push(`CRM sync on but unusable: ${p}`);
    const crm = crmConfigFrom(e);
    if (crm) for (const p of crmReturnProblems(e, crm)) problems.push(`CRM return path refused, it stays off: ${p}`);
  } else if (e.CRM_BITRIX_PORTAL_HOST) {
    const scope = crmScopeProblems(e);
    for (const p of scope) problems.push(`CRM portal refused, nothing is enqueued: ${p}`);
    // Review C2A-04: show before switch-on what would keep the sync from running once it is on.
    for (const p of crmConfigProblems(e)) if (!scope.includes(p)) problems.push(`CRM not ready for switch-on: ${p}`);
  }
  if (Object.keys(process.env).some((k) => k.startsWith("NEXT_PUBLIC_") && (k.includes("BITRIX") || k.includes("CRM_")))) {
    problems.push("A NEXT_PUBLIC_*BITRIX* or NEXT_PUBLIC_*CRM_* variable exists — CRM settings must never reach the browser");
  }
  if (e.CUSTOMER_SUPABASE_AUTH_ENABLED) {
    for (const p of customerAuthConfigProblems(e)) problems.push(`Customer sign-in on but unusable: ${p}`);
  }
  // Audit L10: an MSG91 provider is configured but switched off, so no phone code can be sent.
  const smsSwitchedOff = !e.SMS_OTP_ENABLED && e.SMS_PROVIDER !== "log";
  if (smsSwitchedOff && e.FEATURE_VERIFIED_INQUIRIES === true) {
    // The inquiry phone gate has no email alternative, so the route ignores the flag while SMS codes are off
    // (`verifiedInquiriesEnforced` in inquiry.service.ts). Reported so the setting is not mistaken for active.
    problems.push("FEATURE_VERIFIED_INQUIRIES is on but SMS_OTP_ENABLED is off — the flag is ignored while SMS codes are off, so inquiries are accepted without phone verification; turn FEATURE_VERIFIED_INQUIRIES off or SMS_OTP_ENABLED on");
  }
  if (smsSwitchedOff && e.isProduction && !e.CUSTOMER_SUPABASE_AUTH_ENABLED) {
    problems.push("SMS_OTP_ENABLED is off and CUSTOMER_SUPABASE_AUTH_ENABLED is off — /login offers no sign-in method (bookings and inquiries stay reachable by reference)");
  }
  if (Object.keys(process.env).some((k) => k.startsWith("NEXT_PUBLIC_") && k.includes("SUPABASE"))) {
    problems.push("A NEXT_PUBLIC_*SUPABASE* variable exists — the browser never talks to Supabase; remove it");
  }
  if (Object.keys(process.env).some((k) => k.startsWith("NEXT_PUBLIC_") && k.includes("TRAVELDESK"))) {
    problems.push("A NEXT_PUBLIC_*TRAVELDESK* variable exists — TravelDesk settings must never reach the browser");
  }
  return problems;
}

/**
 * What keeps the Supabase sign-in from working while its switch is on (names
 * only, never values). Shared by the boot check and `customerAuthService.options()`.
 */
export function customerAuthConfigProblems(e: Env): string[] {
  const problems: string[] = [];
  const url = supabaseUrlProblem(e);
  if (url) problems.push(url);
  if (!e.SUPABASE_PUBLISHABLE_KEY) problems.push("SUPABASE_PUBLISHABLE_KEY missing");
  if (!e.SUPABASE_AUTH_SEND_EMAIL_HOOK_SECRET) problems.push("SUPABASE_AUTH_SEND_EMAIL_HOOK_SECRET missing — no sign-in code can be sent");
  if (!e.SUPABASE_AUTH_BEFORE_USER_CREATED_HOOK_SECRET) problems.push("SUPABASE_AUTH_BEFORE_USER_CREATED_HOOK_SECRET missing");
  if (e.isProduction && !e.RESEND_API_KEY) problems.push("RESEND_API_KEY missing — sign-in codes would only be logged");
  if (e.isProduction && !(e.TURNSTILE_SECRET_KEY && e.NEXT_PUBLIC_TURNSTILE_SITE_KEY)) problems.push("Turnstile keys missing — the email code option stays hidden in production (owner Q-B5)");
  if (e.CUSTOMER_OAUTH_ENABLED && !(e.GOOGLE_OAUTH_CLIENT_ID && e.GOOGLE_OAUTH_CLIENT_SECRET)) problems.push("CUSTOMER_OAUTH_ENABLED without GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET — Google stays hidden");
  return problems;
}

/**
 * SUPABASE_URL missing, or not `https://<project>.supabase.co` in production.
 * Shared by the email and the Google options (review 103 finding 15).
 */
export function supabaseUrlProblem(e: Pick<Env, "SUPABASE_URL" | "isProduction">): string | null {
  if (!e.SUPABASE_URL) return "SUPABASE_URL missing";
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(e.SUPABASE_URL) && e.isProduction) return "SUPABASE_URL must be https://<project>.supabase.co in production";
  return null;
}

/** Test/seed helper. */
export function resetEnvCache() {
  cached = null;
  warnedSwitches.clear();
}
