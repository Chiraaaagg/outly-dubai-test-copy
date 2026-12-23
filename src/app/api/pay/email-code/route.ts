import type { NextRequest } from "next/server";
import type { PayLinkCodeResult } from "@/lib/pay-link";
import { assertSameOrigin, handle, json } from "@/server/lib/http";
import { publicRateLimitDb } from "@/server/lib/guards";
import { deskContactService } from "@/server/staffdesk/desk-contact.service";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { codeFailure, PAY_CODE_RATE, PAY_HEADERS, readTokenBody } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/pay/email-code — `{ token }` → `PayLinkCodeResult`. Sends a code to
 * the address staff typed. The request cannot name another one, so whoever
 * holds a forwarded link cannot have the ticket sent to themselves.
 */
export const POST = handle(async (req: NextRequest) => {
  assertSameOrigin(req);
  await publicRateLimitDb(req, "pay.code", PAY_CODE_RATE);
  const { token } = await readTokenBody(req);
  const linkId = await deskPayLinkService.linkIdFor(token);
  let result: PayLinkCodeResult = { ok: false, reason: "unavailable" };
  if (linkId) {
    try {
      await deskContactService.sendCodeForLink(linkId);
      result = { ok: true };
    } catch (e) {
      result = codeFailure(e, "send");
    }
  }
  return json(result, { headers: { ...PAY_HEADERS } });
});
