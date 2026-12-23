import "@/server/wiring";
import type { NextRequest } from "next/server";
import { assertSameOrigin, clientIp, handle, json, userAgent } from "@/server/lib/http";
import { hashIp } from "@/server/lib/crypto";
import { publicRateLimitDb } from "@/server/lib/guards";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { PAY_HEADERS, PAY_START_RATE, readTokenBody } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** One live supplier check and one payment page. */
export const maxDuration = 60;

/**
 * POST /api/pay/start — `{ token }` → `PayLinkStart`: the payment company's
 * page, or why not, with the state to show instead. Price and seats are
 * checked again first; the amount comes from the link, never from the request.
 */
export const POST = handle(async (req: NextRequest) => {
  assertSameOrigin(req);
  await publicRateLimitDb(req, "pay.start", PAY_START_RATE);
  const { token } = await readTokenBody(req);
  const result = await deskPayLinkService.openPayment(token, { ipHash: hashIp(clientIp(req)), userAgent: userAgent(req) });
  return json(result, { headers: { ...PAY_HEADERS } });
});
