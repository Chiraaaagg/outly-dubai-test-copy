import type { NextRequest } from "next/server";
import { assertSameOrigin, handle, json } from "@/server/lib/http";
import { sha256Hex } from "@/server/lib/crypto";
import { publicRateLimit, type RateBudget } from "@/server/lib/guards";
import { enforceMemoryRateLimit } from "@/server/lib/rate-limit";
import { deskPayLinkService } from "@/server/staffdesk/desk-pay-link.service";
import { PAY_HEADERS, PAY_VIEW_RATE, readTokenBody } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PROVISIONAL budget of one link, from any address. An open page asks at most
 * every three seconds and usually far less often, so several people may keep
 * the same link open; it stops one link being read from many addresses.
 */
const PER_TOKEN_RATE: RateBudget = { limit: 120, windowSeconds: 60 };

/**
 * POST /api/pay/view: `{ token }` → `PayLinkView` (src/lib/pay-link.ts), always 200.
 *
 * A read: it writes no row, so a link preview that runs scripts changes
 * nothing (both limits, per IP and per token, are in memory for the same
 * reason). An unknown, a malformed and a cancelled token get the same answer.
 */
export const POST = handle(async (req: NextRequest) => {
  assertSameOrigin(req);
  await publicRateLimit(req, "pay.view", PAY_VIEW_RATE);
  const { token } = await readTokenBody(req);
  // Counted for any string, known or not, and by its hash: the token itself is kept nowhere.
  enforceMemoryRateLimit({ key: `pay.view.token:${sha256Hex(`pay_view:${token}`)}`, ...PER_TOKEN_RATE });
  const view = await deskPayLinkService.view(token);
  return json(view, { headers: { ...PAY_HEADERS } });
});
