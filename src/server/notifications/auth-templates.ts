import { clampSubject, emailShell, escapeHtml, type Rendered, type TemplateContext } from "./templates";

/**
 * Group B customer sign-in emails (side-session plan 92 §1.3, §2.2). Pure, so
 * they are unit-tested directly. Kept beside templates.ts rather than inside
 * it so the documents batch can change that file in parallel; the shared
 * shell, escaping and subject rules are imported from it unchanged.
 *
 *  - The sign-in code: rendered and sent by the Send Email hook at once. The
 *    code is never stored in a notification row, an event or a log.
 *  - "A booking was added to your account": the notice of the automatic
 *    attaches of one sign-in (owner Q10), sent through the outbox and
 *    rendered at send time from the link rows (`ACCOUNT_BOOKING_ATTACHED`).
 *    One email per sign-in and recipient lists every booking attached, each
 *    with its own "This was not me" link carrying that link's token in the
 *    URL fragment (owner decision, 30 Nov 2026: one summary email, not one
 *    email per booking).
 */

export const ACCOUNT_LINK_NOTICE_EVENT = "ACCOUNT_BOOKING_ATTACHED";

function p(html: string) {
  return `<p style="margin:0 0 12px;line-height:1.5">${html}</p>`;
}

export function renderSignInCode(input: { code: string; ttlMinutes: number; supportEmail?: string }): Rendered {
  if (!/^\d{6,10}$/.test(input.code)) throw new Error("renderSignInCode: malformed code");
  const minutes = Math.max(1, Math.round(input.ttlMinutes));
  const text = [
    `Your OUTLYY sign-in code is ${input.code}.`,
    `It expires in ${minutes} minutes and works once.`,
    `If you did not try to sign in, ignore this email. Nobody can sign in without this code.`,
  ].join("\n\n");
  const html =
    p(`Your OUTLYY sign-in code is:`) +
    `<p style="margin:0 0 16px;font-size:28px;font-weight:800;letter-spacing:0.3em;font-variant-numeric:tabular-nums">${escapeHtml(input.code)}</p>` +
    p(`It expires in ${minutes} minutes and works once.`) +
    p(`If you did not try to sign in, ignore this email. Nobody can sign in without this code.`);
  return { subject: clampSubject(`${input.code} is your OUTLYY sign-in code`), text, html: emailShell("Your sign-in code", html, { supportEmail: input.supportEmail } as TemplateContext) };
}

export type AttachRule = "verified_email" | "guest_session";

export interface AccountLinkNoticeContext {
  orderReference: string;
  rule: AttachRule;
  /** "27 Nov 2026, 14:05 Dubai time". */
  attachedLabel: string;
  /** `<site>/booking/not-me#<token>`. */
  notMeLink: string;
  expiresLabel: string;
  supportEmail?: string;
}

export function notMeLink(siteUrl: string, token: string): string {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error("notMeLink: malformed token");
  return `${siteUrl.replace(/\/+$/, "")}/booking/not-me#${token}`;
}

const HOW: Record<AttachRule, string> = {
  verified_email: "someone signed in to an OUTLYY account with this email address, confirmed by a one-time code or by Google",
  guest_session: "someone signed in to an OUTLYY account on the same browser that paid for the booking",
};

/** One booking of an attach notice. */
export type AccountLinkNoticeItem = Omit<AccountLinkNoticeContext, "supportEmail">;

const BUTTON_STYLE = "display:inline-block;background:#1c1917;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none";

/** The notice of a single attach. The same email as the summary of one booking. */
export function renderAccountLinkNotice(ctx: AccountLinkNoticeContext): Rendered {
  const { supportEmail, ...item } = ctx;
  return renderAccountLinkDigest({ bookings: [item], supportEmail });
}

/**
 * The notice of every attach of one sign-in, to one recipient. One booking
 * reads as the single notice; several are listed in attach order, each with
 * its own "This was not me" link, which removes only that booking.
 */
export function renderAccountLinkDigest(ctx: { bookings: readonly AccountLinkNoticeItem[]; supportEmail?: string }): Rendered {
  const bookings = ctx.bookings;
  if (!bookings.length) throw new Error("renderAccountLinkDigest: no bookings");
  const shell = (title: string, html: string) => emailShell(title, html, { supportEmail: ctx.supportEmail } as TemplateContext);

  const [only] = bookings;
  if (bookings.length === 1 && only) {
    const b = only;
    const how = HOW[b.rule];
    const text = [
      `Booking ${b.orderReference} was added to an OUTLYY account on ${b.attachedLabel}, because ${how}.`,
      `If that was you, there is nothing to do: the booking is in your account, and your booking links still work.`,
      `If it was not you, remove the booking from that account: ${b.notMeLink}`,
      `The link works once, until ${b.expiresLabel}. Our team is told when it is used.`,
    ].join("\n\n");
    const html =
      p(`Booking <strong>${escapeHtml(b.orderReference)}</strong> was added to an OUTLYY account on ${escapeHtml(b.attachedLabel)}, because ${escapeHtml(how)}.`) +
      p(`If that was you, there is nothing to do: the booking is in your account, and your booking links still work.`) +
      p(`If it was not you:`) +
      p(`<a href="${escapeHtml(b.notMeLink)}" style="${BUTTON_STYLE}">This was not me</a>`) +
      p(escapeHtml(`The link works once, until ${b.expiresLabel}. Our team is told when it is used.`));
    return { subject: clampSubject(`Booking ${b.orderReference} was added to an account`), text, html: shell("A booking was added to an account", html) };
  }

  const n = bookings.length;
  const text = [
    `${n} bookings were added to an OUTLYY account:`,
    ...bookings.map((b) =>
      [
        `- Booking ${b.orderReference}, added on ${b.attachedLabel}, because ${HOW[b.rule]}.`,
        `  If it was not you, remove this booking from that account: ${b.notMeLink}`,
        `  This link works once, until ${b.expiresLabel}.`,
      ].join("\n"),
    ),
    `If that was you, there is nothing to do: the bookings are in your account, and your booking links still work.`,
    `Each "not me" link removes only its own booking. Our team is told when one is used.`,
  ].join("\n\n");
  const html =
    p(`${n} bookings were added to an OUTLYY account:`) +
    `<ul style="list-style:none;margin:0 0 12px;padding:0">` +
    bookings
      .map(
        (b) =>
          `<li style="border:1px solid #e7e5e4;border-radius:12px;padding:12px 16px;margin:0 0 12px">` +
          p(`Booking <strong>${escapeHtml(b.orderReference)}</strong>, added on ${escapeHtml(b.attachedLabel)}, because ${escapeHtml(HOW[b.rule])}.`) +
          p(`If it was not you: <a href="${escapeHtml(b.notMeLink)}" style="${BUTTON_STYLE}">This was not me (${escapeHtml(b.orderReference)})</a>`) +
          `<p style="margin:0;line-height:1.5;font-size:13px;color:#57534e">${escapeHtml(`This link works once, until ${b.expiresLabel}.`)}</p>` +
          `</li>`,
      )
      .join("") +
    `</ul>` +
    p(`If that was you, there is nothing to do: the bookings are in your account, and your booking links still work.`) +
    p(escapeHtml(`Each "not me" link removes only its own booking. Our team is told when one is used.`));
  return { subject: clampSubject(`${n} bookings were added to an account`), text, html: shell(`${n} bookings were added to an account`, html) };
}
