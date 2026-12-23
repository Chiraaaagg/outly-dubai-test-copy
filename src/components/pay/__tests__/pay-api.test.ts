import { afterEach, describe, expect, it, vi } from "vitest";
import { PAY_API, PAY_LINK_REFUSAL_TEXT, type PayLinkView } from "@/lib/pay-link";
import { checkEmailCode, fetchPayView, PAY_UNREACHABLE_TEXT, sendEmailCode, startPayment } from "../pay-api";

/** The payment page's calls: the token goes in the body only, one press is one request, every answer is a value. */

const TOKEN = "Synthetic-pay_token-0123456789abcdef0123";
const STRIPE = "https://checkout.stripe.com/c/pay/cs_test_synthetic";
const ENDED: PayLinkView = { state: "ended", summary: null, reference: null, email: null };

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the token", () => {
  it("travels in a POST body, never in an address", async () => {
    const fetchMock = answer({});
    await fetchPayView(TOKEN);
    await startPayment(TOKEN);
    await sendEmailCode(TOKEN);
    await checkEmailCode(TOKEN, "123456");
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([PAY_API.view, PAY_API.start, PAY_API.sendCode, PAY_API.checkCode]);
    for (const [path, init] of fetchMock.mock.calls) {
      expect(path).not.toContain(TOKEN);
      expect(init).toMatchObject({ method: "POST", cache: "no-store", referrerPolicy: "no-referrer", credentials: "same-origin" });
      expect(JSON.parse(String(init?.body)).token).toBe(TOKEN);
    }
  });
});

describe("fetchPayView", () => {
  it("returns the state, and the neutral one for an unknown link", async () => {
    answer(ENDED);
    expect(await fetchPayView(TOKEN)).toEqual({ ok: true, view: ENDED });
    answer({ error: { code: "NOT_FOUND" } }, 404);
    expect(await fetchPayView(TOKEN)).toMatchObject({ ok: true, view: { state: "unavailable" } });
  });

  it("never shows a malformed answer as a state", async () => {
    answer({ state: "something_new", summary: null, reference: null, email: null });
    expect(await fetchPayView(TOKEN)).toEqual({ ok: false, busy: false });
    answer({ state: "open", summary: null, reference: null, email: null });
    expect(await fetchPayView(TOKEN)).toEqual({ ok: false, busy: false });
  });

  it("tells too many requests from no connection", async () => {
    answer({}, 429);
    expect(await fetchPayView(TOKEN)).toEqual({ ok: false, busy: true });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await fetchPayView(TOKEN)).toEqual({ ok: false, busy: false });
  });
});

describe("startPayment", () => {
  it("two presses send one request and get the same page", async () => {
    const fetchMock = answer({ ok: true, redirectUrl: STRIPE });
    const [a, b] = await Promise.all([startPayment(TOKEN), startPayment(TOKEN)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ kind: "redirect", url: STRIPE });
    expect(b).toEqual(a);
    await startPayment(TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a production build opens Stripe's page only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    answer({ ok: true, redirectUrl: "https://checkout.stripe.com.example.test/pay" });
    expect(await startPayment(TOKEN)).toEqual({ kind: "refused", text: PAY_LINK_REFUSAL_TEXT.cannot_pay_now, view: null });
  });

  it.each(["try_again", "cannot_pay_now", "closing_earlier"] as const)("%s shows the contract's text", async (reason) => {
    answer({ ok: false, reason, view: ENDED }, 409);
    expect(await startPayment(TOKEN)).toEqual({ kind: "refused", text: PAY_LINK_REFUSAL_TEXT[reason], view: ENDED });
  });

  it("a changed state brings its own page and no extra sentence", async () => {
    answer({ ok: false, reason: "state", view: ENDED });
    expect(await startPayment(TOKEN)).toEqual({ kind: "refused", text: null, view: ENDED });
  });

  it("a rate limit, a server fault and a lost connection all invite another try", async () => {
    for (const status of [429, 500]) {
      answer({ error: { code: "X" } }, status);
      expect(await startPayment(TOKEN)).toEqual({ kind: "refused", text: PAY_LINK_REFUSAL_TEXT.try_again, view: null });
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await startPayment(TOKEN)).toEqual({ kind: "refused", text: PAY_UNREACHABLE_TEXT, view: null });
  });
});

describe("the email code", () => {
  it("passes the contract's answers on and calls anything else failed", async () => {
    answer({ ok: true });
    expect(await checkEmailCode(TOKEN, "123456")).toEqual({ ok: true });
    answer({ ok: false, reason: "wrong" });
    expect(await checkEmailCode(TOKEN, "123456")).toEqual({ ok: false, reason: "wrong" });
    answer({}, 429);
    expect(await sendEmailCode(TOKEN)).toEqual({ ok: false, reason: "limit" });
    answer({}, 500);
    expect(await sendEmailCode(TOKEN)).toEqual({ ok: false, reason: "failed" });
  });
});
