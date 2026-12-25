"use server";

import "@/server/wiring";
import { z } from "zod";
import { parseWith } from "@/server/lib/http";
import { authService } from "@/server/services/auth.service";
import {
  CHANGE_DETAILS_MAX,
  CHANGE_DETAILS_MIN,
  CHANGE_EVIDENCE_MAX,
  CHANGE_REASON_MAX,
  CHANGE_REFERENCE_MAX,
  type ChangeRequestView,
  type CloseChangeInput,
  type OpenChangeInput,
} from "@/server/staffdesk/after-sale-contracts";
import { changeRequestService } from "@/server/staffdesk/change-request.service";
import { runAction, type ActionResult } from "./result";

/**
 * Change requests on a booked activity (doc 34 section 3.3), from the Desk file and from the booking page. Both kinds
 * of staff use them, with or without the Desk, so the session is checked here and the rights in the service.
 */

const id = z.uuid("This page is out of date. Reload it.");
const openSchema = z.strictObject({
  orderItemId: id,
  kind: z.enum(["date", "guests", "name", "hotel", "other"], "Choose what should change."),
  wantedDate: z.iso.date("Choose a date").optional(),
  details: z.string().trim().min(CHANGE_DETAILS_MIN, `Write at least ${CHANGE_DETAILS_MIN} characters.`).max(CHANGE_DETAILS_MAX),
});
const closeSchema = z.strictObject({
  id,
  outcome: z.enum(["changed", "rebooked", "refused", "withdrawn"], "Choose the outcome."),
  reason: z.string().trim().max(CHANGE_REASON_MAX).optional(),
  newReference: z.string().trim().max(CHANGE_REFERENCE_MAX).optional(),
  evidenceRef: z.string().trim().max(CHANGE_EVIDENCE_MAX).optional(),
});

export async function openChangeRequest(input: OpenChangeInput): Promise<ActionResult<ChangeRequestView>> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies();
    return changeRequestService.open(actor, parseWith(openSchema, input));
  });
}

export async function closeChangeRequest(input: CloseChangeInput): Promise<ActionResult<ChangeRequestView>> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies();
    return changeRequestService.close(actor, parseWith(closeSchema, input));
  });
}
