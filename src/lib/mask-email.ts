/**
 * The one email mask for customer copy: "j•••@example.com". The first
 * character of the local part, a fixed mask, then the domain in full.
 *
 * Dependency-free and client-safe: the checkout verify card, the sign-in code
 * form and the server's booking-status projection all use it.
 */

/** What callers that must show something put in place of a non-address. */
export const EMAIL_MASK_PLACEHOLDER = "•••";

export interface MaskEmailOptions {
  /** Lower-case the shown character and the domain (the booking-status projection). */
  lowerCase?: boolean;
}

/**
 * The masked address, or null for anything that is not an address: no "@",
 * nothing before or after the last "@", whitespace in the domain, or a domain
 * over 120 characters. Surrounding whitespace is ignored. Never echoes the
 * rest of the local part.
 */
export function maskEmail(email: string | null | undefined, options: MaskEmailOptions = {}): string | null {
  const v = (email ?? "").trim();
  const at = v.lastIndexOf("@");
  if (at < 1 || at === v.length - 1) return null;
  let domain = v.slice(at + 1);
  if (options.lowerCase) domain = domain.toLowerCase();
  if (domain.length > 120 || /\s/.test(domain)) return null;
  const first = Array.from(v)[0] ?? "";
  return `${options.lowerCase ? first.toLowerCase() : first}•••@${domain}`;
}

/** `maskEmail`, with "•••" in place of null, for copy that always names a destination. */
export function maskEmailOrPlaceholder(email: string | null | undefined): string {
  return maskEmail(email) ?? EMAIL_MASK_PLACEHOLDER;
}
