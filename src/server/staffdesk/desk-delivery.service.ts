import "server-only";
import { waLink } from "@/app/admin/_components/inquiry/format";
import { CHANGE_LINE_CHAT } from "@/lib/ticket-lines";
import { requirePermission, SYSTEM_ACTOR } from "../lib/actor";
import { audit } from "../lib/audit";
import { hmacFor, sha256Hex } from "../lib/crypto";
import { prisma, TX_OPTIONS } from "../lib/db";
import { env } from "../lib/env";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { enqueueCrmSync } from "../crm/crm.outbox";
import { isSerializationFailure } from "../services/auth.service";
import { capabilityService } from "../services/capability.service";
import { normaliseContact } from "../services/contact-verification.service";
import { documentService } from "../services/document.service";
import { generatedKindEnabled, invoiceFileForPayment } from "../services/generated-document.read";
import { notificationService } from "../services/notification.service";
import { customerTimeslot } from "../services/order-status.service";
import { settingsService } from "../services/settings.service";
import { ticketFactsForOrder } from "../services/ticket-facts.service";
import type { DeskActor, DeskDeliveryService, DeskTicketView } from "./contracts";
import { deskEmailChecked, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { deskRefusal } from "./desk-refusal";

/**
 * Giving the ticket to the client (doc 31 §2.8, §2.13).
 *
 *  - What is offered: the operator's own ticket or voucher file, only while it
 *    is issued, valid and its booking stands (`documentService.listForOrder`
 *    returns nothing for a released or cancelled one). The branded entry file
 *    made from it takes its place when that switch is on. A cover page is never
 *    offered: it carries no code. The invoice comes beside the ticket, never
 *    without one. The addresses are the existing ticket routes, which check the
 *    person again and write their audit row before any byte.
 *  - The chat address opens WhatsApp with a ready text. It cannot carry a file,
 *    so "opened" is all that is ever recorded, never "sent".
 *  - Email goes only to an address the client confirmed with a code. After
 *    payment the order holds that address; a new one replaces it only once it
 *    is checked too.
 */

/** Read by the status screen and by the unopened-ticket alert. */
export const CHAT_OPENED_ACTION = "desk.whatsapp_opened";
const OPENED_ACTIONS = ["tickets.view_document", "tickets.view_generated_document"];

const ORDER_SELECT = {
  id: true,
  reference: true,
  status: true,
  leadName: true,
  leadPhone: true,
  leadEmail: true,
  items: { orderBy: { id: "asc" as const }, select: { id: true, titleSnapshot: true, serviceDate: true, timeslot: true, quoteId: true } },
};

/** The booking file's order: the newest one the Desk made for it. */
function deskOrderOf(db: DeskDb, fileId: string) {
  return db.order.findFirst({
    where: { sourceInquiryId: fileId, items: { some: { fulfilmentOrigin: "staff_desk" } } },
    orderBy: [{ placedAt: "desc" }, { id: "desc" }],
    select: ORDER_SELECT,
  });
}
type DeskOrder = NonNullable<Awaited<ReturnType<typeof deskOrderOf>>>;

type TicketDocument = DeskTicketView["documents"][number];

/** The files staff may hand over now, with the items they are for. Empty until a ticket is ready. */
async function readyDocuments(order: DeskOrder): Promise<{ documents: TicketDocument[]; itemIds: string[] }> {
  const ready = (await documentService.listForOrder(order.id)).flatMap((item) => {
    if (item.fulfilment !== "issued") return [];
    const files = (["tickets_pdf", "voucher_pdf"] as const).flatMap((kind) => {
      const newest = item.documents.filter((d) => d.kind === kind && d.status === "valid").sort((a, b) => b.version - a.version)[0];
      return newest ? [{ id: newest.id, kind }] : [];
    });
    return files.length ? [{ itemId: item.orderItemId, files }] : [];
  });
  if (!ready.length) return { documents: [], itemIds: [] };

  const branded = await brandedFiles(ready.flatMap((r) => r.files));
  const documents: TicketDocument[] = ready.flatMap(({ itemId, files }) => {
    const title = order.items.length > 1 ? order.items.find((i) => i.id === itemId)?.titleSnapshot : undefined;
    return files.map(({ id, kind }): TicketDocument => {
      const name = kind === "voucher_pdf" ? "Voucher" : "Ticket";
      const label = title ? `${name}: ${title}` : name;
      const entry = branded.get(id);
      return entry
        ? { id: entry, kind: "entry", label, href: `/api/tickets/generated/${entry}` }
        : { id, kind: kind === "voucher_pdf" ? "voucher" : "ticket", label, href: `/api/tickets/documents/${id}` };
    });
  });

  const paid = await prisma.payment.findFirst({ where: { orderId: order.id, capturedAt: { not: null } }, orderBy: { capturedAt: "desc" }, select: { id: true } });
  const invoice = paid ? await invoiceFileForPayment(paid.id) : null;
  if (invoice) documents.push({ id: invoice.generatedDocumentId, kind: "invoice", label: "Invoice", href: `/api/tickets/generated/${invoice.generatedDocumentId}` });
  return { documents, itemIds: ready.map((r) => r.itemId) };
}

/** Supplier file id to its verified `entry_pdf`, under the same switches as the route that serves it. */
async function brandedFiles(files: { id: string; kind: string }[]): Promise<Map<string, string>> {
  const e = env();
  if (!generatedKindEnabled("entry_pdf", e)) return new Map();
  const sources = files.filter((f) => (e.BRANDED_ENTRY_PDF_KINDS as readonly string[]).includes(f.kind)).map((f) => f.id);
  if (!sources.length) return new Map();
  const rows = await prisma.generatedDocument.findMany({
    where: { sourceDocumentId: { in: sources }, kind: "entry_pdf", status: "valid" },
    orderBy: { version: "asc" },
    select: { id: true, sourceDocumentId: true },
  });
  return new Map(rows.map((r) => [r.sourceDocumentId!, r.id]));
}

/* -------------------------------------------------------------- chat text */

export interface TicketChatText {
  leadName: string;
  reference: string;
  items: { title: string; serviceDate: Date; timeslot: string | null; validUntil: string | null }[];
  /** The selling line from Settings, already checked. Empty: none. */
  sellingLine: string;
}

const utc = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(d);

/** "15:00" as "3:00 pm". Any other stored text is left out: the message says nothing it cannot say plainly. */
function clock(timeslot: string | null): string | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(customerTimeslot(timeslot) ?? "");
  if (!m) return null;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "am" : "pm"}`;
}

/** The ready chat message (doc 31 §2.8, doc 34 §3.6). First name, activity, date, reference and the two closing lines: no link, code or price. */
export function ticketChatText(input: TicketChatText): string {
  const first = input.leadName.trim().split(/\s+/)[0];
  const items = input.items.map((i) => {
    const time = clock(i.timeslot);
    const day = `${utc(i.serviceDate, { weekday: "short" })} ${utc(i.serviceDate, { day: "numeric", month: "short" })}`;
    return {
      title: i.title.trim(),
      when: `${i.title.trim()} on ${day}${time ? ` at ${time}` : ""}`,
      validUntil: !time && i.validUntil ? utc(new Date(`${i.validUntil}T00:00:00Z`), { day: "numeric", month: "short", year: "numeric" }) : null,
    };
  });
  const one = items.length === 1;
  const validity = items.filter((i) => i.validUntil).map((i) => ` ${one ? "It's" : `${i.title} is`} valid until ${i.validUntil}.`);
  return (
    `${first ? `Hi ${first}` : "Hi"}, ${one ? "here's your ticket" : "here are your tickets"} for ${items.map((i) => i.when).join(" and ")}.${validity.join("")}` +
    ` Show the PDF when you arrive. Booking reference ${input.reference}.` +
    `\n\n${[CHANGE_LINE_CHAT, input.sellingLine].filter(Boolean).join(" ")}`
  );
}

async function chatHref(order: DeskOrder, itemIds: string[]): Promise<string> {
  const [facts, messages] = await Promise.all([ticketFactsForOrder(order.id, { orderItemIds: itemIds }), settingsService.messages()]);
  const items = order.items
    .filter((i) => itemIds.includes(i.id))
    .map((i) => ({ title: i.titleSnapshot, serviceDate: i.serviceDate, timeslot: i.timeslot, validUntil: facts.get(i.id)?.validUntil ?? null }));
  return waLink(order.leadPhone, ticketChatText({ leadName: order.leadName, reference: order.reference, items, sellingLine: messages.line }));
}

/* ---------------------------------------------------------------- service */

export const deskDeliveryService: DeskDeliveryService = {
  async ticket(actor: DeskActor, fileId: string): Promise<DeskTicketView | null> {
    requirePermission(actor, "desk.tickets.own");
    await loadDeskFile(prisma, actor, fileId, "see");
    const order = await deskOrderOf(prisma, fileId);
    if (!order) return null;
    const { documents, itemIds } = await readyDocuments(order);
    if (!documents.length) return null;

    // The invoice does not count: the client still has no ticket after it was opened.
    const ticketIds = documents.filter((d) => d.kind !== "invoice").map((d) => d.id);
    const [chat, opened, chatOpened, emailed] = await Promise.all([
      chatHref(order, itemIds),
      prisma.auditLog.findFirst({
        where: { entityType: { in: ["supplier_document", "generated_document"] }, entityId: { in: ticketIds }, action: { in: OPENED_ACTIONS } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      prisma.auditLog.findFirst({
        where: { entityType: "desk_file", entityId: fileId, action: CHAT_OPENED_ACTION, after: { path: ["orderId"], equals: order.id } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      order.leadEmail
        ? prisma.notification.findFirst({
            where: { orderId: order.id, event: "TICKETS_READY", channel: "email", recipient: order.leadEmail, sentAt: { not: null }, status: { in: ["sent", "delivered", "read"] } },
            orderBy: { sentAt: "desc" },
            select: { sentAt: true },
          })
        : null,
    ]);
    return {
      documents,
      chatHref: chat,
      openedAt: opened?.createdAt.toISOString() ?? null,
      chatOpenedAt: chatOpened?.createdAt.toISOString() ?? null,
      emailedAt: emailed?.sentAt?.toISOString() ?? null,
    };
  },

  async chatOpened(actor: DeskActor, fileId: string): Promise<void> {
    requirePermission(actor, "desk.tickets.own");
    await loadDeskFile(prisma, actor, fileId, "act");
    const order = await deskOrderOf(prisma, fileId);
    if (!order || !(await readyDocuments(order)).documents.length) throw deskRefusal("ticket_not_ready");
    await audit(actor, CHAT_OPENED_ACTION, { type: "desk_file", id: fileId }, { after: { orderId: order.id, phone: hmacFor("lookup", order.leadPhone) } });
  },

  async resend(actor: DeskActor, fileId: string): Promise<void> {
    requirePermission(actor, "desk.tickets.own");
    await loadDeskFile(prisma, actor, fileId, "act");
    const order = await deskOrderOf(prisma, fileId);
    if (!order) throw deskRefusal("ticket_not_ready");
    const result = await notificationService.resendTicketsFromDesk(actor, { fileId, orderId: order.id });
    if (!result.ok) throw deskRefusal(result.reason === "limit" ? "resend_limit" : result.reason === "nothing_to_send" ? "ticket_not_ready" : "email_not_checked");
    if (result.outcome === "failed") throw Errors.conflict("The email did not go out. Give the ticket yourself.");
  },

  /**
   * The new address goes on the lead only. The order keeps its checked address
   * until the client reads back the code sent to the new one: a typing mistake
   * here must not send a ticket to a stranger, or stop one on its way.
   */
  async changeEmail(actor: DeskActor, fileId: string, email: string): Promise<void> {
    requirePermission(actor, "desk.tickets.own");
    const address = normaliseContact("email", email);
    if (!address) throw Errors.validation({ email: "Check the email address" });
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      const order = await deskOrderOf(tx, fileId);
      if (order?.status === "pending_payment") throw deskRefusal("payment_open");
      const lead = await tx.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { leadEmail: true } });
      const before = lead.leadEmail ? normaliseContact("email", lead.leadEmail) : null;
      if (before === address && deskEmailChecked(file, address)) return;
      await tx.inquiry.update({ where: { id: fileId }, data: { leadEmail: address } });
      await tx.deskFile.update({ where: { inquiryId: fileId }, data: { contactChannel: null, contactHash: null, contactVerifiedAt: null } });
      await audit(
        actor,
        "desk.email_changed",
        { type: "desk_file", id: fileId },
        { before: { email: before ? hmacFor("lookup", before) : null }, after: { orderId: order?.id ?? null, email: hmacFor("lookup", address) } },
        tx,
      );
      await enqueueCrmSync(tx, [{ type: "inquiry", id: fileId }]);
    }, TX_OPTIONS);
  },

  /**
   * The client's code was right and an order exists: the checked address goes
   * on the order, takes the place of the old one everywhere it opened a door,
   * and the ticket email goes out if the ticket is ready. Safe to call again.
   * Called by the contact service, which has already decided who may ask.
   */
  async onEmailChecked(fileId: string): Promise<void> {
    const apply = () => prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const [file, lead, order] = await Promise.all([
        tx.deskFile.findUnique({ where: { inquiryId: fileId } }),
        tx.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { leadEmail: true } }),
        deskOrderOf(tx, fileId),
      ]);
      if (!file || !order || order.status === "payment_failed" || order.status === "cancelled") return null;
      const address = lead.leadEmail ? normaliseContact("email", lead.leadEmail) : null;
      if (!address || !deskEmailChecked(file, address)) return null;

      const quote = await tx.quote.findUnique({ where: { usedByOrderId: order.id }, select: { id: true } });
      const quoteId = quote?.id ?? order.items[0]?.quoteId;
      // Without its quote the check cannot be stored, and the address may not be used unchecked.
      if (!quoteId) throw Errors.internal();
      const contactHash = sha256Hex(address);
      const stored = await tx.orderContactVerification.findUnique({ where: { quoteId_channel: { quoteId, channel: "email" } }, select: { contactHash: true, orderId: true } });
      const before = order.leadEmail ? normaliseContact("email", order.leadEmail) : null;
      if (before === address && stored?.contactHash === contactHash && stored.orderId === order.id) return { orderId: order.id, again: false };

      // One row per quote and channel, changed in place: the old address stops being a way to recover the booking.
      const check = { orderId: order.id, contactHash, method: "email_code", verifiedAt: file.contactVerifiedAt! };
      await tx.orderContactVerification.upsert({ where: { quoteId_channel: { quoteId, channel: "email" } }, create: { id: uuidv7(), quoteId, channel: "email", ...check }, update: check });
      await tx.order.update({ where: { id: order.id }, data: { leadEmail: address } });
      // Links already mailed to another address stop working.
      if (before && before !== address) await capabilityService.revokeAllForOrders(tx, [order.id], "staff");
      const again = before !== address && (await tx.notification.count({ where: { orderId: order.id, event: "TICKETS_READY", channel: "email", recipient: { equals: address, mode: "insensitive" } } })) > 0;
      await audit(
        SYSTEM_ACTOR,
        "desk.email_applied",
        { type: "desk_file", id: fileId },
        { before: { email: before ? hmacFor("lookup", before) : null }, after: { orderId: order.id, email: hmacFor("lookup", address) } },
        tx,
      );
      await enqueueCrmSync(tx, [{ type: "inquiry", id: fileId }]);
      return { orderId: order.id, again };
    }, TX_OPTIONS);
    // The supplier's confirmation takes the order before the lead (`markDeskLeadWon`), this takes the lead first.
    const done = await apply().catch((error: unknown) => {
      if (!isSerializationFailure(error)) throw error;
      return apply();
    });
    if (done) await notificationService.onDeskAddressChecked(done);
  },
};
