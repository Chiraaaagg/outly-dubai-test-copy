import "server-only";
import type { Prisma } from "@prisma/client";
import { hasPermission, requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS } from "../lib/db";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import type { DeskHandoverService } from "./contracts";
import { currentHolder, isFileId, loadDeskFile, lockDeskFile } from "./desk-access";
import { deskRefusal } from "./desk-refusal";

/**
 * Handing a booking to a colleague (doc 31 §2.11, §2.26). It is given, never taken: only
 * the person the booking is with now, or a manager, may hand it over, and nobody may name
 * themselves. An open payment, a link and an approval go with the file unchanged.
 */

/** Someone who can work on the Desk today: active, enrolled for sign-in, and holding `desk.use`. */
const ON_THE_DESK = {
  status: "active",
  deletedAt: null,
  totpEnabled: true,
  roles: { some: { role: { permissions: { some: { permission: "desk.use" } } } } },
} satisfies Prisma.AdminUserWhereInput;

export const deskHandoverService: DeskHandoverService = {
  async colleagues(actor, fileId) {
    requirePermission(actor, "desk.use");
    const file = await loadDeskFile(prisma, actor, fileId, "act");
    const holder = await currentHolder(prisma, file);
    const staff = await prisma.adminUser.findMany({
      where: { ...ON_THE_DESK, id: { notIn: [actor.id, holder] } },
      orderBy: { fullName: "asc" },
      select: { id: true, fullName: true, whatsappDisplayName: true, roles: { select: { role: { select: { permissions: { where: { permission: "desk.approve" }, select: { permission: true } } } } } } },
    });
    return staff.map((u) => ({ id: u.id, name: u.whatsappDisplayName ?? u.fullName, manager: u.roles.some((r) => r.role.permissions.length > 0) }));
  },

  async handOver(actor, fileId, toStaffId) {
    requirePermission(actor, "desk.use");
    if (toStaffId === actor.id) throw Errors.conflict("You cannot take a booking yourself. The person it is with, or another manager, hands it over.");
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      const from = await currentHolder(tx, file);
      // Narrower than opening the file: someone who once took a payment on it may not pass it on.
      if (from !== actor.id && !hasPermission(actor, "desk.approve")) throw deskRefusal("not_your_file");
      const target = isFileId(toStaffId) ? await tx.adminUser.findFirst({ where: { ...ON_THE_DESK, id: toStaffId }, select: { id: true } }) : null;
      if (!target) throw Errors.validation({ toStaffId: "Choose a colleague who works on the Desk" });
      // A double press.
      if (from === target.id) return;
      const now = new Date();
      await tx.deskFileHandler.updateMany({ where: { inquiryId: fileId, removedAt: null }, data: { removedAt: now } });
      await tx.deskFileHandler.create({ data: { id: uuidv7(), inquiryId: fileId, staffUserId: target.id, addedBy: actor.id, addedAt: now } });
      await audit(actor, "desk.handed_over", { type: "desk_file", id: fileId }, { before: { holder: from }, after: { holder: target.id } }, tx);
    }, TX_OPTIONS);
  },
};
