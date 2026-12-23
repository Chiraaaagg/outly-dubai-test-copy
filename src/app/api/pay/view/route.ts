import type { NextRequest } from "next/server";
import { assertSameOrigin, handle, json } from "@/server/lib/http";
import { publicRateLimit } from "@/server/lib/guards";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { PAY_HEADERS, PAY_VIEW_RATE, readTokenBody } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/pay/view — `{ token }` → `PayLinkView` (src/lib/pay-link.ts), always 200.
 *
 * A read: it writes no row, so a link preview that runs scripts changes
 * nothing (the per-IP limit is in memory for the same reason). An unknown, a
 * malformed and a cancelled token get the same answer.
 */
export const POST = handle(async (req: NextRequest) => {
  assertSameOrigin(req);
  await publicRateLimit(req, "pay.view", PAY_VIEW_RATE);
  const { token } = await readTokenBody(req);
  const view = await deskPayLinkService.view(token);
  return json(view, { headers: { ...PAY_HEADERS } });
});
