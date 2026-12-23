/**
 * SMS one-time-code switch (security audit L10).
 *
 * One server env var, `SMS_OTP_ENABLED`, read in four places that must always
 * agree:
 *
 *   - the typed boot environment (`src/server/lib/env.ts`), which decides
 *     whether the SMS registry may use an MSG91 mode at all;
 *   - the request proxy (`src/proxy.ts`, edge runtime, reads `process.env`
 *     directly), which opens the MSG91 and hCaptcha hosts in the storefront
 *     CSP only while it is on;
 *   - `next.config.mjs`, which inlines it into both bundles as
 *     `NEXT_PUBLIC_SMS_OTP_ENABLED` ("on" / "off"), so the browser never loads
 *     the MSG91 widget, and never carries its public token, while it is off;
 *   - `src/lib/msg91-widget.ts`, which reads that inlined value.
 *
 * Off (the default: unset, empty, "false" or any other value) means no SMS
 * code is ever sent through MSG91, by the server or by the browser widget.
 * Sign-in, checkout and booking recovery then offer the email code instead.
 * Only the exact string "true" turns it on, like every other release switch
 * (`strictBool` in env.ts). The MSG91 code stays in place, so turning it back
 * on is this one value and a redeploy.
 *
 * Plain JavaScript so next.config.mjs can import it too.
 *
 * @param {string | undefined} raw
 * @returns {boolean}
 */
export function smsOtpEnabled(raw) {
  return raw === "true";
}

/**
 * The value next.config.mjs inlines as `NEXT_PUBLIC_SMS_OTP_ENABLED`.
 *
 * @param {string | undefined} raw
 * @returns {"on" | "off"}
 */
export function smsOtpPublicFlag(raw) {
  return smsOtpEnabled(raw) ? "on" : "off";
}
