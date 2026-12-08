"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { SiteLink as Link } from "@/components/ui/site-link";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  CONSENT_ALL,
  CONSENT_NONE,
  CONSENT_REOPEN_EVENT,
  getConsent,
  setConsent,
  type ConsentChoice,
} from "@/lib/consent";

/**
 * Cookie consent gate.
 *
 * Renders nothing until the client has mounted and read the stored decision,
 * so the server HTML is identical for everyone and nothing flashes. While no
 * decision exists, `src/lib/analytics.ts` writes no identifier cookies and
 * sends no events — the banner is the gate, not a notice posted after the
 * fact.
 *
 * Reject is as prominent as Accept, which PECR and the EDPB both require and
 * which most banners quietly ignore. There is no "X" that means yes.
 *
 * Layout adapted from "Expandable Consent Banner" by olewandowski1 (21st.dev
 * demo id 26802, component id 13451,
 * https://21st.dev/@olewandowski1/components/cookie-consent-5), retrieved 2 Dec
 * 2026 through the connected 21st.dev MCP. Licence: 21st.dev, owner's Pro
 * licence; no separate licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/cookie-consent-5-olewandowski1.tsx.txt. Frontend review
 * 140, package B6-3, owner pick 26, decision D-13:
 *
 *  - Kept from the author: one panel, a short title and sentence, a
 *    "customise" control that expands one row per category inline (name,
 *    one-line description, a switch on the right), "Strictly necessary"
 *    always on, Reject and Accept side by side.
 *  - Changed: every optional switch starts off (the author's analytics switch
 *    started on; D-13); a reopened banner shows the stored choice. "Reject all"
 *    and "Accept all" are two equal 44px outline buttons, then "Choose" as a
 *    text button that expands the switches (`aria-expanded`), then "Save my
 *    choice" inside the expanded part. Every button records a choice through
 *    the existing consent store (`setConsent`, `CONSENT_ALL`, `CONSENT_NONE`;
 *    cookie, version and analytics gating unchanged); the author's buttons
 *    only closed the demo. The author's dismiss "X" (closes without a choice,
 *    20px) is removed. "Strictly necessary" says "Always on" in text instead
 *    of a disabled switch. The demo's centred `min-h-svh` wrapper and card
 *    become a full-width bar fixed to the bottom, named as a region by its
 *    heading. Switches are OUTLYY's `Switch` (pick 28), not the registry's
 *    Radix switch. shadcn `Separator` replaced by borders; OUTLYY tokens.
 *  - Added: never taller than half the viewport (it scrolls inside itself);
 *    it sits above `StickyActionBar` (offset by `--sticky-bar-h`) instead of
 *    covering it; opened from "Cookie settings", focus moves to its heading
 *    and returns to the opener after a choice; it publishes its height as
 *    `--cookie-banner-height` so the page can scroll clear of it.
 */

// Never taller than half the viewport: on short viewports (phones, landscape, 200% zoom) it shrinks
// and scrolls inside itself, so the page above stays usable and nothing in the banner is cut off.
// It stands on top of the sticky action bar (StickyActionBar publishes --sticky-bar-h) rather than over it.
const PANEL =
  "fixed inset-x-0 bottom-[var(--sticky-bar-h,0px)] z-50 max-h-[50svh] overflow-y-auto overscroll-contain border-t border-ink-200 bg-paper/98 shadow-[var(--shadow-sticky)] backdrop-blur [@media(max-height:30rem)]:max-h-[40svh]";

/** The banner's height while shown; `globals.css` reserves it below the page so it never covers content. */
const HEIGHT_VAR = "--cookie-banner-height";

const DETAILS_ID = "cookie-choices";

/** What the switches show before any choice exists (D-13: every optional category off). */
export const COOKIE_SWITCH_DEFAULTS = { measurement: CONSENT_NONE.measurement, marketing: CONSENT_NONE.marketing };

/** The switches' starting state: the stored choice when reopened, otherwise all off. */
export function initialSwitches(current: Pick<ConsentChoice, "measurement" | "marketing"> | null) {
  return {
    measurement: current?.measurement ?? COOKIE_SWITCH_DEFAULTS.measurement,
    marketing: current?.marketing ?? COOKIE_SWITCH_DEFAULTS.marketing,
  };
}

export function CookieBanner() {
  const [decision, setDecision] = useState<ConsentChoice | null | undefined>(undefined);
  const [details, setDetails] = useState(false);
  const [measurement, setMeasurement] = useState(COOKIE_SWITCH_DEFAULTS.measurement);
  const [marketing, setMarketing] = useState(COOKIE_SWITCH_DEFAULTS.marketing);
  const [focusRequest, setFocusRequest] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** The control that reopened the banner ("Cookie settings"), so focus can go back to it. */
  const opener = useRef<HTMLElement | null>(null);
  const shown = decision === null;

  useEffect(() => {
    setDecision(getConsent());
    const reopen = () => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      const start = initialSwitches(getConsent());
      setMeasurement(start.measurement);
      setMarketing(start.marketing);
      setDetails(true);
      setDecision(null);
      setFocusRequest((n) => n + 1);
    };
    window.addEventListener(CONSENT_REOPEN_EVENT, reopen);
    return () => window.removeEventListener(CONSENT_REOPEN_EVENT, reopen);
  }, []);

  // Opened from "Cookie settings": move focus into the banner, to its heading.
  useEffect(() => {
    if (focusRequest === 0 || !shown) return;
    heading.current?.focus();
  }, [focusRequest, shown]);

  // While shown, publish the banner's height so the page can scroll its last content clear of it.
  useEffect(() => {
    const el = panel.current;
    if (!shown || !el) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty(HEIGHT_VAR, `${Math.ceil(el.getBoundingClientRect().height)}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(HEIGHT_VAR);
    };
  }, [shown]);

  // `undefined` = not read yet (server render and first paint); `null` = undecided.
  if (decision === undefined || decision) return null;

  const decide = (choice: { measurement: boolean; marketing: boolean }) => {
    setDecision(setConsent(choice));
    setDetails(false);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus();
  };

  return (
    <CookieBannerView
      panelRef={panel}
      headingRef={heading}
      details={details}
      measurement={measurement}
      marketing={marketing}
      onToggleDetails={() => setDetails((d) => !d)}
      onMeasurementChange={setMeasurement}
      onMarketingChange={setMarketing}
      onRejectAll={() => decide(CONSENT_NONE)}
      onAcceptAll={() => decide(CONSENT_ALL)}
      onSave={() => decide({ measurement, marketing })}
    />
  );
}

export interface CookieBannerViewProps {
  details: boolean;
  measurement: boolean;
  marketing: boolean;
  onToggleDetails: () => void;
  onMeasurementChange: (next: boolean) => void;
  onMarketingChange: (next: boolean) => void;
  onRejectAll: () => void;
  onAcceptAll: () => void;
  onSave: () => void;
  panelRef?: RefObject<HTMLElement | null>;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

/** The banner's markup, without state (exported for the unit test). */
export function CookieBannerView({
  details,
  measurement,
  marketing,
  onToggleDetails,
  onMeasurementChange,
  onMarketingChange,
  onRejectAll,
  onAcceptAll,
  onSave,
  panelRef,
  headingRef,
}: CookieBannerViewProps) {
  return (
    <section ref={panelRef} className={PANEL} aria-labelledby="cookie-title" aria-describedby="cookie-body">
      <div className="container-page py-4 [@media(max-height:30rem)]:py-2">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
          <div className="min-w-0">
            <h2 id="cookie-title" ref={headingRef} tabIndex={-1} className="text-base font-bold text-ink-900 outline-hidden focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800">
              Cookies, honestly
            </h2>
            <p id="cookie-body" className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-700">
              We use a few cookies to keep the site working. Those are always on. Beyond that we&apos;d
              like to count visits and remember how you found us, which helps us spend less on ads and
              more on prices. Say no and the site works exactly the same.{" "}
              <Link href="/cookies" className="relative after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] font-semibold underline underline-offset-2">
                What each cookie does
              </Link>{" "}
              ·{" "}
              <Link href="/privacy" className="relative after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] font-semibold underline underline-offset-2">
                Privacy policy
              </Link>
            </p>

            {details && (
              <fieldset
                id={DETAILS_ID}
                className="mt-3 divide-y divide-ink-200 rounded-[var(--radius-control)] border border-ink-200 bg-shell/60 px-3"
              >
                <legend className="sr-only">Choose which cookies to allow</legend>

                <div className="flex min-h-11 items-start justify-between gap-4 py-2.5 text-sm">
                  <span className="min-w-0 text-ink-700">
                    <strong className="block text-ink-900">Strictly necessary</strong>
                    Your sign-in, your cart and this choice. The site cannot work without them.
                  </span>
                  <span className="shrink-0 pt-0.5 text-sm font-semibold text-ink-700">Always on</span>
                </div>

                <ChoiceRow
                  id="cookie-measurement"
                  title="Measurement"
                  checked={measurement}
                  onCheckedChange={onMeasurementChange}
                >
                  A random id so we can count returning visits and see which pages fail people. Uses Google
                  Analytics, Microsoft Clarity (session recordings with your details hidden) and PostHog.{" "}
                  <span className="text-ink-600">outlyy_aid, outlyy_sid</span>
                </ChoiceRow>

                <ChoiceRow
                  id="cookie-marketing"
                  title="Advertising attribution"
                  checked={marketing}
                  onCheckedChange={onMarketingChange}
                >
                  Remembers which ad or search brought you, including Google and Meta click identifiers,
                  so we know which spend is worth repeating.{" "}
                  <span className="text-ink-600">outlyy_attr</span>
                </ChoiceRow>

                <div className="py-3">
                  <Button size="md" variant="secondary" block className="sm:w-auto" onClick={onSave}>
                    Save my choice
                  </Button>
                </div>
              </fieldset>
            )}
          </div>

          <div className="flex shrink-0 flex-col gap-2 lg:w-64">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button size="md" variant="outline" block onClick={onRejectAll}>
                Reject all
              </Button>
              <Button size="md" variant="outline" block onClick={onAcceptAll}>
                Accept all
              </Button>
            </div>
            <button
              type="button"
              aria-expanded={details}
              aria-controls={details ? DETAILS_ID : undefined}
              onClick={onToggleDetails}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 self-center rounded-[var(--radius-control)] px-3 text-sm font-semibold text-ink-900 underline underline-offset-4 hover:bg-ink-100 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800 lg:self-stretch"
            >
              Choose
              <ChevronDown
                aria-hidden="true"
                className={cn("h-4 w-4 transition-transform duration-[160ms] motion-reduce:transition-none", details && "rotate-180")}
              />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function ChoiceRow({
  id,
  title,
  checked,
  onCheckedChange,
  children,
}: {
  id: string;
  title: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      {/* Clicking the text toggles the switch too; the switch's name is the title, the rest its description. */}
      <label htmlFor={id} className="min-w-0 cursor-pointer pt-1.5 text-ink-700">
        <strong id={`${id}-label`} className="block text-ink-900">
          {title}
        </strong>
        <span id={`${id}-hint`}>{children}</span>
      </label>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
      />
    </div>
  );
}
