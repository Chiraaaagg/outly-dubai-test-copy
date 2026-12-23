import type { NextRequest } from "next/server";
import type { PayLinkCodeResult } from "@/lib/pay-link";
import { assertSameOrigin, handle, json } from "@/server/lib/http";
import { publicRateLimitDb } from "@/server/lib/guards";
import { deskContactService } from "@/server/staffdesk/desk-contact.service";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { codeFailure, PAY_CODE_RATE, PAY_HEADERS, readCodeBody } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/pay/email-check — `{ token, code }` → `PayLinkCodeResult`. */
export const POST = handle(async (req: NextRequest) => {
  assertSameOrigin(req);
  await publicRateLimitDb(req, "pay.code", PAY_CODE_RATE);
  const { token, code } = await readCodeBody(req);
  const linkId = await deskPayLinkService.linkIdFor(token);
  let result: PayLinkCodeResult = { ok: false, reason: "unavailable" };
  if (linkId) {
    try {
      await deskContactService.checkCodeForLink(linkId, code);
      result = { ok: true };
    } catch (e) {
      result = codeFailure(e, "check");
    }
  }
  return json(result, { headers: { ...PAY_HEADERS } });
});
