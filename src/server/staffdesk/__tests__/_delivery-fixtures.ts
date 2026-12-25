import { randomBytes } from "node:crypto";
import { uuidv7 } from "@/server/lib/ids";
import type { DeskActor } from "@/server/staffdesk/contracts";
import { ROLE_PERMISSIONS, type RoleCode } from "@/server/lib/permissions";
import { syntheticPhone, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { cleanupCustomerRows, guestSession, instantOrder, sha, type CustomerFixtures, type InstantOrder } from "@/server/__tests__/b5/customer-fixtures";
import { makeInquiry } from "@/server/__tests__/security/_mercury-fixtures";

/**
 * Sold Desk files for the delivery, ticket access and CRM suites (not a test
 * file). A sale is the instant order fixture with the marks of a Desk order,
 * written after its booking row: the insert trigger that ties a Desk booking
 * to its authorisation has its own suite. Synthetic people and amounts only.
 */

type Prisma = typeof import("@/server/lib/db").prisma;

export interface DeskSale extends InstantOrder {
  fileId: string;
  docId: string | null;
}

export interface DeskSaleOptions {
  label: string;
  /** Distinct per sale of a run: the client's synthetic number. */
  n: number;
  createdBy: string;
  /** Typed on the lead. */
  typedEmail?: string;
  /** Checked by a code before payment, so on the order too. */
  checkedEmail?: string;
  /** Default true: a valid voucher file. */
  ticket?: boolean;
  bookingState?: string | null;
  orderStatus?: "pending_payment" | "paid" | "confirmed";
  capturedMinor?: bigint;
}

export const testEmail = (run: string, label: string) => `zz-sec-${run}-${label}@outlyy.test`;

export function deskActor(staff: StaffFixture, role: RoleCode): DeskActor {
  return { type: role === "desk_approver" ? "admin" : "agent", id: staff.id, sessionId: staff.sessionId, roles: [role], permissions: new Set(ROLE_PERMISSIONS[role]) };
}

export async function addVoucher(prisma: Prisma, sale: Pick<InstantOrder, "id" | "itemId" | "bookingId">, version = 1): Promise<string> {
  const id = uuidv7();
  await prisma.supplierDocument.create({
    data: {
      id,
      supplierBookingId: sale.bookingId!,
      orderId: sale.id,
      orderItemId: sale.itemId,
      kind: "voucher_pdf",
      version,
      status: "valid",
      source: "pdf_download",
      storageKey: `test/${randomBytes(16).toString("hex")}`,
      contentType: "application/pdf",
      byteSize: 64,
      sha256: randomBytes(32).toString("hex"),
      customerVisible: true,
    },
  });
  return id;
}

export async function deskSale(prisma: Prisma, run: string, fx: CustomerFixtures, o: DeskSaleOptions): Promise<DeskSale> {
  const phone = syntheticPhone(run, o.n);
  const typed = o.typedEmail ?? o.checkedEmail ?? testEmail(run, o.label);
  const lead = await makeInquiry(run, { leadPhone: phone, product: fx.product, label: o.label, leadEmail: typed });
  await prisma.deskFile.create({
    data: {
      inquiryId: lead.id,
      createdBy: o.createdBy,
      deliveryChoice: o.checkedEmail ? "email" : "by_staff",
      ...(o.checkedEmail ? { contactChannel: "email", contactHash: sha(o.checkedEmail), contactVerifiedAt: new Date() } : {}),
    },
  });
  const guest = await guestSession(prisma, fx);
  const order = await instantOrder(prisma, run, fx, {
    label: o.label,
    owner: { kind: "guest", guestSessionId: guest.id },
    sagaState: "fulfilled",
    capturedMinor: o.capturedMinor ?? 45_000n,
    bookingState: o.bookingState === undefined ? "confirmed" : o.bookingState,
    orderStatus: o.orderStatus ?? "confirmed",
    ...(o.checkedEmail ? { verified: { channel: "email" as const, contact: o.checkedEmail } } : {}),
  });
  await prisma.order.update({ where: { id: order.id }, data: { rail: "assisted", sourceInquiryId: lead.id, leadPhone: phone, leadEmail: o.checkedEmail ?? null } });
  await prisma.orderItem.update({ where: { id: order.itemId }, data: { fulfilmentOrigin: "staff_desk", timeslot: "4711@15:00" } });
  const docId = order.bookingId && o.ticket !== false ? await addVoucher(prisma, order) : null;
  return { ...order, fileId: lead.id, docId };
}

/** The client's code was right for this address, as `deskContactService` stores it. */
export async function markChecked(prisma: Prisma, fileId: string, email: string): Promise<void> {
  await prisma.deskFile.update({ where: { inquiryId: fileId }, data: { deliveryChoice: "email", contactChannel: "email", contactHash: sha(email), contactVerifiedAt: new Date() } });
}

/** Everything `deskSale` and the flows under test wrote. Then `cleanupBusinessRows` and `cleanupPeople`. */
export async function cleanupDeskSales(prisma: Prisma, fx: CustomerFixtures | undefined, sales: DeskSale[]): Promise<void> {
  const files = sales.map((s) => s.fileId);
  await prisma.generatedDocument.deleteMany({ where: { orderId: { in: sales.map((s) => s.id) } } });
  // Append-only: triggers off for this transaction (as in group-c-documents.db.test.ts).
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.supplierBookingEvent.deleteMany({ where: { supplierBookingId: { in: sales.flatMap((s) => s.bookingId ?? []) } } });
  });
  await cleanupCustomerRows(prisma, fx);
  await prisma.notification.deleteMany({ where: { inquiryId: { in: files } } });
  await prisma.deskFileHandler.deleteMany({ where: { inquiryId: { in: files } } });
  await prisma.deskFile.deleteMany({ where: { inquiryId: { in: files } } });
}
