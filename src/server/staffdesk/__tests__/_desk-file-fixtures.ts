import type { Prisma } from "@prisma/client";
import { createStaff, type StaffFixture } from "../../__tests__/helpers/fixtures";
import { db, leadTag, publishedProduct } from "../../__tests__/security/_mercury-fixtures";
import { sha256Hex } from "../../lib/crypto";
import { resetEnvCache } from "../../lib/env";
import { formatReference, uuidv7 } from "../../lib/ids";
import { ROLE_PERMISSIONS, staffActorType, type RoleCode } from "../../lib/permissions";
import type { DeskActor, DeskDraft, DeskLineDraft } from "../contracts";

/**
 * Synthetic people, product and money rows for the booking file, approval, contact and
 * handover suites (doc 31 §2.18). Everything is tagged with the run id. Timeline events,
 * approvals and links are append-only and name their lead and staff, so `retire` takes away
 * access and visibility instead of deleting.
 */

export type DeskStaff = StaffFixture & { actor: DeskActor };

export async function deskStaff(run: string, label: string, roles: RoleCode[], opts: Parameters<typeof createStaff>[3] = {}): Promise<DeskStaff> {
  const staff = await createStaff(run, label, roles, opts);
  return {
    ...staff,
    actor: { type: staffActorType(roles), id: staff.id, sessionId: staff.sessionId, roles, permissions: new Set(roles.flatMap((r) => ROLE_PERMISSIONS[r])) },
  };
}

export function switchDesk(on: boolean): void {
  process.env.STAFF_DESK_ENABLED = String(on);
  resetEnvCache();
}

export interface DeskProduct {
  id: string;
  mappingId: string;
}

const unit = (unitId: string, supplierUnit: string, aed: number, inr: number) => ({
  unitId, label: unitId, per: "person", ageMin: null, ageMax: null, residency: "any", heightMinCm: null, heightMaxCm: null, seatConsuming: true, minQty: 0, maxQty: 9, price: { aed, inr }, supplierUnit,
});

/** A published product with one option: adults AED 100 / INR 2,500, children AED 60 / INR 1,500. Synthetic prices. */
export async function deskProduct(run: string): Promise<DeskProduct> {
  const prisma = await db();
  const seed = await prisma.product.findUniqueOrThrow({ where: { id: (await publishedProduct()).id } });
  const id = uuidv7();
  const slug = `zz-desk-${run}`;
  const variant = { id: "std", name: "Standard", blurb: "Synthetic", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false, units: [unit("adult", "adult", 100, 2500), unit("child", "child", 60, 1500)] };
  await prisma.product.create({
    data: {
      id,
      slug,
      title: `zz desk tour ${run}`,
      tier: seed.tier,
      status: "published",
      categorySlug: seed.categorySlug,
      confirmation: "instant",
      durationMinutes: seed.durationMinutes,
      content: { ...(seed.content as Prisma.JsonObject), id, slug, title: `zz desk tour ${run}`, relatedSlugs: [], variants: [variant] },
    },
  });
  const supplier = await prisma.supplier.create({ data: { id: uuidv7(), code: `zz-desk-${run}`, name: "zz desk supplier", source: "api", adapter: "traveldesk" } });
  const mapping = await prisma.productSupplierMapping.create({ data: { id: uuidv7(), productId: id, supplierId: supplier.id, variantCode: "std" } });
  return { id, mappingId: mapping.id };
}

export const SERVICE_DATE = "2030-01-15";

export function draftOf(product: DeskProduct, over: Partial<DeskLineDraft> = {}): DeskDraft {
  return { lines: [{ productId: product.id, variantId: "std", mappingId: product.mappingId, serviceDate: SERVICE_DATE, slotRef: "zz-slot@15:00", units: { adult: 2 }, pickup: null, ...over }] };
}

export const clientName = (run: string) => `${leadTag(run)} Client`;

/** A staff quote for the file, as the price check stores it. Only the columns the approval row points at matter here. */
export async function staffQuote(staffId: string, fileId: string, draftHash: string, totalMinor = 260_000n): Promise<string> {
  const prisma = await db();
  const id = uuidv7();
  await prisma.quote.create({
    data: {
      id,
      fingerprint: sha256Hex(`zz-desk:${id}`),
      ownerKind: "staff",
      staffUserId: staffId,
      currency: "AED",
      totalMinor,
      lines: [],
      request: { deskFileId: fileId, draftHash, lines: [], currency: "AED", couponCode: null },
      expiresAt: new Date(Date.now() + 15 * 60_000),
    },
  });
  return id;
}

/** A Desk order of the file in the state asked for. No payment rows: these suites only ask whether money is open. */
export async function deskOrder(run: string, fileId: string, status: "pending_payment" | "paid" | "payment_failed"): Promise<string> {
  const prisma = await db();
  const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT nextval('order_ref_seq') AS n`;
  const id = uuidv7();
  const { leadPhone } = await prisma.inquiry.findUniqueOrThrow({ where: { id: fileId } });
  const guest = await prisma.guest.create({ data: { id: uuidv7(), phoneE164: leadPhone, fullName: clientName(run) } });
  await prisma.order.create({
    data: {
      id,
      guestId: guest.id,
      reference: formatReference("OUT", n),
      status,
      rail: "assisted",
      paymentCollection: "gateway",
      currency: "AED",
      subtotalInr: 0n,
      subtotalAed: 20_000n,
      totalInr: 0n,
      totalAed: 20_000n,
      leadName: clientName(run),
      leadPhone,
      sourceInquiryId: fileId,
      paidAt: status === "paid" ? new Date() : null,
    },
  });
  return id;
}

export async function deskLink(staff: DeskStaff, fileId: string, over: Partial<Prisma.DeskPayLinkUncheckedCreateInput> = {}): Promise<string> {
  const prisma = await db();
  const id = uuidv7();
  await prisma.deskPayLink.create({
    data: {
      id,
      inquiryId: fileId,
      idempotencyKey: `zz-${id}`,
      draftHash: "zz-draft",
      snapshot: {},
      currency: "AED",
      rail: "aed_card",
      totalMinor: 20_000n,
      totalAedMinor: 20_000n,
      reservedNetAedMinor: 10_000n,
      approvalFromMinor: 250_000n,
      issuedBy: staff.id,
      sessionId: staff.sessionId,
      tokenHash: sha256Hex(`zz-token:${id}`),
      expiresAt: new Date(Date.now() + 60 * 60_000),
      ...over,
    },
  });
  return id;
}

export async function auditActions(fileId: string): Promise<string[]> {
  const prisma = await db();
  return (await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId }, orderBy: { id: "asc" }, select: { action: true } })).map((r) => r.action);
}

export async function retire(run: string): Promise<void> {
  const prisma = await db();
  await prisma.product.updateMany({ where: { slug: `zz-desk-${run}` }, data: { status: "draft" } });
  await prisma.adminUser.updateMany({ where: { email: { startsWith: `zz-sec-${run}-` } }, data: { status: "suspended" } });
}
