"use server";

import "@/server/wiring";
import { z } from "zod";
import type { Permission } from "@/server/lib/permissions";
import { parseWith } from "@/server/lib/http";
import { authService } from "@/server/services/auth.service";
import { deskActorFrom } from "@/server/staffdesk/desk-actor";
import { deskApprovalService } from "@/server/staffdesk/desk-approval.service";
import { deskCheckoutService } from "@/server/staffdesk/desk-checkout.service";
import { deskContactService } from "@/server/staffdesk/desk-contact.service";
import { deskDeliveryService } from "@/server/staffdesk/desk-delivery.service";
import { deskFileService } from "@/server/staffdesk/desk-file.service";
import { deskHandoverService } from "@/server/staffdesk/desk-handover.service";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { deskQuoteService } from "@/server/staffdesk/desk-quote.service";
import { deskReviewService } from "@/server/staffdesk/desk-review.service";
import { deskSearchService } from "@/server/staffdesk/desk-search.service";
import { deskStatusService } from "@/server/staffdesk/desk-status.service";
import type { DeskSalesFilter, DeskSalesPage } from "@/server/staffdesk/after-sale-contracts";
import type {
  DeskActor,
  DeskChangedField,
  DeskCheck,
  DeskCommitResult,
  DeskDraft,
  DeskFileView,
  DeskLead,
  DeskListRow,
  DeskOffer,
  DeskOfferDetail,
  DeskSellStop,
  DeskStatus,
  NewBookingInput,
} from "@/server/staffdesk/contracts";
import { runAction, type ActionResult } from "./result";

/**
 * Staff Desk server actions (docs/backend/31-staff-booking-workspace-plan.md).
 *
 * Each one resolves the session with its permission, checks the payload and
 * calls one Desk service method. The service checks the permission and who may
 * open the file again, and writes the audit row. Nothing here decides a price,
 * a limit or a state.
 *
 * No action takes a staff code, except `closeDeskOrder` (admin only). The code
 * in `checkEmailCode` is the client's own.
 *
 * Nothing is revalidated here: every Desk page is rendered per request, and the
 * booking screen reads `deskFile` again after a change.
 */

const id = z.uuid("This page is out of date. Reload it.");
const dubaiDate = z.iso.date("Choose a date");
/** Made in the browser, once per press: a repeated press gives the same result. */
const pressKey = z.string().trim().min(8).max(100);
const phone = z.string().trim().regex(/^\+[1-9]\d{6,14}$/, "Enter the full number with its country code");
const isEmail = (v: string) => z.email().safeParse(v).success;
const email = z.string().trim().max(254).refine(isEmail, "Check the email address");
/** An empty field means no address. */
const optionalEmail = z.string().trim().max(254).refine((v) => v === "" || isEmail(v), "Check the email address").optional();
const clientName = z.string().trim().min(2, "Enter the client's name").max(120);
const clientSchema = z.strictObject({ name: clientName, phoneE164: phone, email: optionalEmail }).transform((c) => ({ ...c, email: c.email || undefined }));
const newBookingSchema = z.strictObject({ name: clientName, phoneE164: phone, email: optionalEmail, idempotencyKey: pressKey }).transform((c) => ({ ...c, email: c.email || undefined }));
const search = z.string().trim().max(120);
const reason = z.string().trim().min(2, "Choose a reason").max(200);
const clientCode = z.string().trim().regex(/^\d{4,8}$/, "Type the client's code");
const staffTotp = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app");

/** Option codes are short text from the catalogue ("std", "vip"), not uuids. */
const variantCode = z.string().trim().min(1).max(100);
const offerRef = z.strictObject({ productId: id, variantId: variantCode });
const slotRefText = z.string().min(1).max(200);
const draftSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        productId: id,
        variantId: variantCode,
        mappingId: id,
        serviceDate: dubaiDate.nullable(),
        slotRef: slotRefText.nullable(),
        units: z.record(z.string().min(1).max(100), z.number().int().min(0).max(99)),
        ages: z.record(z.string().min(1).max(100), z.array(z.number().int().min(0).max(120)).max(99)).optional(),
        pickup: z.strictObject({ hotelRef: z.string().min(1).max(100), hotelName: z.string().trim().min(1).max(200) }).nullable(),
      }),
    )
    .max(10),
});

/** Session, permission, then one service call. */
async function run<T>(permission: Permission, call: (actor: DeskActor) => Promise<T>): Promise<ActionResult<T>> {
  return runAction(async () => {
    const session = await authService.requireCookies(permission);
    return call(deskActorFrom(session));
  });
}

/* ------------------------------------------------------------ the booking */

export async function createBooking(input: NewBookingInput): Promise<ActionResult<{ fileId: string }>> {
  return run("desk.use", (actor) => deskFileService.create(actor, parseWith(newBookingSchema, input)));
}

export async function openLead(inquiryId: string): Promise<ActionResult<{ fileId: string }>> {
  return run("desk.use", (actor) => deskFileService.openLead(actor, parseWith(id, inquiryId)));
}

export async function leadForPhone(phoneE164: string): Promise<ActionResult<DeskLead | null>> {
  return run("desk.use", async (actor) => {
    const lead = await deskFileService.leadForPhone(actor, parseWith(phone, phoneE164));
    // A finished sale is not the way on: the form then offers another booking for the same client.
    return lead?.deskFile ? { ...lead, sold: await deskStatusService.sold(actor, lead.id) } : lead;
  });
}

export async function searchLeads(query: string): Promise<ActionResult<DeskLead[]>> {
  return run("desk.use", (actor) => deskFileService.searchLeads(actor, parseWith(search, query)));
}

export async function updateClient(fileId: string, input: { name: string; phoneE164: string; email?: string }): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskFileService.updateClient(actor, parseWith(id, fileId), parseWith(clientSchema, input)));
}

export async function updateDraft(fileId: string, draft: DeskDraft): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskFileService.updateDraft(actor, parseWith(id, fileId), parseWith(draftSchema, draft)));
}

export async function moveToManual(fileId: string, why: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskFileService.moveToManual(actor, parseWith(id, fileId), parseWith(reason, why)));
}

export async function colleagues(fileId: string): Promise<ActionResult<{ id: string; name: string; manager: boolean }[]>> {
  return run("desk.use", (actor) => deskHandoverService.colleagues(actor, parseWith(id, fileId)));
}

export async function handOver(fileId: string, toStaffId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskHandoverService.handOver(actor, parseWith(id, fileId), parseWith(id, toStaffId)));
}

/* -------------------------------------------------------------- searching */

export async function searchOffers(query: string): Promise<ActionResult<DeskOffer[]>> {
  return run("desk.use", (actor) => deskSearchService.offers(actor, parseWith(search, query)));
}

export async function getOffer(ref: { productId: string; variantId: string }): Promise<ActionResult<DeskOfferDetail>> {
  return run("desk.use", (actor) => deskSearchService.offer(actor, parseWith(offerRef, ref)));
}

export async function startTimes(ref: { productId: string; variantId: string; serviceDate: string }): Promise<ActionResult<{ slotRef: string; label: string; seatsLeft: number | null }[]>> {
  return run("desk.use", (actor) => deskSearchService.startTimes(actor, parseWith(offerRef.extend({ serviceDate: dubaiDate }), ref)));
}

export async function pickupHotels(ref: { productId: string; variantId: string }, query: string): Promise<ActionResult<{ hotelRef: string; name: string }[]>> {
  return run("desk.use", (actor) => deskSearchService.pickupHotels(actor, parseWith(offerRef, ref), parseWith(search, query)));
}

/* ------------------------------------------------------ price and approval */

export async function checkPrice(fileId: string): Promise<ActionResult<DeskCheck>> {
  return run("desk.use", (actor) => deskQuoteService.price(actor, parseWith(id, fileId)));
}

export async function requestApproval(fileId: string, quoteId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskApprovalService.request(actor, parseWith(id, fileId), parseWith(id, quoteId)));
}

export async function refreshForApproval(fileId: string): Promise<ActionResult<{ check: DeskCheck; changes: DeskChangedField[] }>> {
  return run("desk.approve", (actor) => deskQuoteService.refreshForApproval(actor, parseWith(id, fileId)));
}

export async function reviewChange(fileId: string, quoteId: string): Promise<ActionResult<void>> {
  return run("desk.approve", (actor) => deskApprovalService.reviewChange(actor, parseWith(id, fileId), parseWith(id, quoteId)));
}

export async function approve(fileId: string, quoteId: string): Promise<ActionResult<{ approvalId: string; expiresAt: string }>> {
  return run("desk.approve", (actor) => deskApprovalService.approve(actor, parseWith(id, fileId), parseWith(id, quoteId)));
}

/** Staff take back their own request; only a manager can take back an approval. The service decides which it is. */
export async function withdrawApproval(fileId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskApprovalService.withdraw(actor, parseWith(id, fileId)));
}

/* -------------------------------------------------------- ticket delivery */

export async function sendEmailCode(fileId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskContactService.sendCode(actor, parseWith(id, fileId)));
}

/** `code` is the one the client reads out of their own email. */
export async function checkEmailCode(fileId: string, code: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskContactService.checkCode(actor, parseWith(id, fileId), parseWith(clientCode, code)));
}

export async function giveTicketMyself(fileId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskContactService.giveMyself(actor, parseWith(id, fileId)));
}

/** Not a React hook: "use the email address after all". Client components import it under another name. */
export async function useEmail(fileId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskContactService.useEmail(actor, parseWith(id, fileId)));
}

export async function ticketChatOpened(fileId: string): Promise<ActionResult<void>> {
  return run("desk.tickets.own", (actor) => deskDeliveryService.chatOpened(actor, parseWith(id, fileId)));
}

export async function resendTicket(fileId: string): Promise<ActionResult<void>> {
  return run("desk.tickets.own", (actor) => deskDeliveryService.resend(actor, parseWith(id, fileId)));
}

export async function changeTicketEmail(fileId: string, address: string): Promise<ActionResult<void>> {
  return run("desk.tickets.own", (actor) => deskDeliveryService.changeEmail(actor, parseWith(id, fileId), parseWith(email, address)));
}

/* ---------------------------------------------------------------- payment */

export async function takePayment(input: { fileId: string; quoteId: string; approveOwn?: boolean }): Promise<ActionResult<DeskCommitResult>> {
  return run("desk.commit", (actor) => deskCheckoutService.start(actor, parseWith(z.strictObject({ fileId: id, quoteId: id, approveOwn: z.boolean().optional() }), input)));
}

export async function cancelPayment(fileId: string): Promise<ActionResult<{ result: "cancelled" | "closing" }>> {
  return run("desk.use", (actor) => deskCheckoutService.cancelPayment(actor, parseWith(id, fileId)));
}

export async function sendPaymentLink(input: { fileId: string; quoteId: string; approveOwn?: boolean; idempotencyKey: string }): Promise<ActionResult<{ linkId: string; url: string; expiresAt: string }>> {
  return run("desk.commit", (actor) =>
    deskPayLinkService.issue(actor, parseWith(z.strictObject({ fileId: id, quoteId: id, approveOwn: z.boolean().optional(), idempotencyKey: pressKey }), input)),
  );
}

export async function cancelLink(fileId: string): Promise<ActionResult<{ result: "cancelled" | "closing" }>> {
  return run("desk.use", (actor) => deskPayLinkService.cancel(actor, parseWith(id, fileId)));
}

/** No link in the answer means the total or terms changed, or it needs approval: show the fresh total. */
export async function replaceLink(input: { fileId: string; approveOwn?: boolean; idempotencyKey: string }): Promise<ActionResult<{ linkId: string | null }>> {
  return run("desk.commit", (actor) => deskPayLinkService.replace(actor, parseWith(z.strictObject({ fileId: id, approveOwn: z.boolean().optional(), idempotencyKey: pressKey }), input)));
}

export async function linkCopied(fileId: string): Promise<ActionResult<void>> {
  return run("desk.use", (actor) => deskPayLinkService.copied(actor, parseWith(id, fileId)));
}

/** Admin only: frees a booking whose payment was stopped for a person. The one Desk action with a staff code. */
export async function closeDeskOrder(orderId: string, totpCode: string): Promise<ActionResult<void>> {
  return run("desk.approve", (actor) => deskCheckoutService.closeOrder(actor, parseWith(id, orderId), parseWith(staffTotp, totpCode)));
}

/* ---------------------------------------------------------------- reading */

export async function deskList(): Promise<ActionResult<DeskListRow[]>> {
  return run("desk.use", (actor) => deskStatusService.list(actor));
}

export async function deskFile(fileId: string): Promise<ActionResult<DeskFileView>> {
  return run("desk.use", (actor) => deskStatusService.view(actor, parseWith(id, fileId)));
}

/** The light poll. */
export async function deskStatus(fileId: string): Promise<ActionResult<DeskStatus>> {
  return run("desk.use", (actor) => deskStatusService.status(actor, parseWith(id, fileId)));
}

/** Why this person can take no payment, or null. Said on the Desk home before a booking is started. */
export async function deskSellStop(): Promise<ActionResult<DeskSellStop | null>> {
  return run("desk.use", (actor) => deskStatusService.sellStop(actor));
}

export async function deskUnread(): Promise<ActionResult<number>> {
  return run("desk.use", (actor) => deskStatusService.unread(actor));
}

const salesFilter = z.strictObject({
  reviewed: z.boolean(),
  range: z.strictObject({ from: dubaiDate, to: dubaiDate }).nullish(),
  soldBy: id.nullish(),
  page: z.number().int().min(1).optional(),
});
export async function deskSales(filter: DeskSalesFilter): Promise<ActionResult<DeskSalesPage>> {
  return run("desk.approve", (actor) => deskReviewService.salesPage(actor, parseWith(salesFilter, filter)));
}

export async function markReviewed(orderId: string, note?: string): Promise<ActionResult<void>> {
  return run("desk.approve", (actor) => deskReviewService.markReviewed(actor, parseWith(id, orderId), parseWith(z.string().trim().max(500).optional(), note) || undefined));
}
