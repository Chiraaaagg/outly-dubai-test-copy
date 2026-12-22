/**
 * Post-sign-in destination guard for the storefront — the customer-side twin
 * of `safeNext` in `src/app/admin/(auth)/auth-client.tsx`.
 *
 * Only a same-site storefront path is honoured. A single leading slash can
 * never be scheme-relative ("//host") or absolute ("scheme://"); backslashes,
 * whitespace and control characters are rejected outright because browsers
 * normalise "\\" to "/" and strip tabs/newlines before parsing. Auth, admin
 * and API paths are never a sensible landing spot after sign-in.
 */

const FALLBACK = "/account";

const BLOCKED = /^\/(?:admin|api|login|signup|_next)(?:[/?#]|$)/;

export function safeNext(raw: string | null | undefined, fallback = FALLBACK): string {
  if (!raw || raw.length > 512) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  if (/[\\\s\u0000-\u001F\u007F]/.test(raw) || raw.includes("://")) return fallback;
  if (BLOCKED.test(raw)) return fallback;
  return raw;
}
