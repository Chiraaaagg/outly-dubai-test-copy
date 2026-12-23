import { describe, expect, it } from "vitest";
import { PAY_TOKEN_KEY, payTokenFromHash, readPayArrival } from "../pay-token";

/** How /pay takes its token from the link and gives it up again. Synthetic tokens only. */

const TOKEN = "Synthetic-pay_token-0123456789abcdef0123";

function fakeWindow(url: string, held: Record<string, string> = {}, storage: "works" | "blocked" = "works") {
  const u = new URL(url, "https://outlyy.test");
  const replaced: string[] = [];
  const win = {
    location: { hash: u.hash, pathname: u.pathname, search: u.search },
    history: { state: { kept: true }, replaceState: (_s: unknown, _t: string, to: string) => void replaced.push(to) },
    get sessionStorage() {
      if (storage === "blocked") throw new DOMException("denied", "SecurityError");
      return {
        getItem: (k: string) => held[k] ?? null,
        setItem: (k: string, v: string) => void (held[k] = v),
        removeItem: (k: string) => void delete held[k],
      };
    },
  };
  return { win: win as unknown as Window, held, replaced };
}

describe("payTokenFromHash", () => {
  it("reads the token and drops punctuation a chat stuck to the link", () => {
    expect(payTokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(payTokenFromHash(`#${TOKEN}.`)).toBe(TOKEN);
    expect(payTokenFromHash(`#${TOKEN})`)).toBe(TOKEN);
  });

  it("refuses an empty or damaged one", () => {
    expect(payTokenFromHash("")).toBeNull();
    expect(payTokenFromHash("#")).toBeNull();
    expect(payTokenFromHash("#a b<c")).toBeNull();
  });
});

describe("readPayArrival", () => {
  it("moves the token to this tab's storage and clears the address bar", () => {
    const { win, held, replaced } = fakeWindow(`/pay#${TOKEN}`);
    expect(readPayArrival(win)).toEqual({ token: TOKEN, returned: null });
    expect(held).toEqual({ [PAY_TOKEN_KEY]: TOKEN });
    expect(replaced).toEqual(["/pay"]);
  });

  it("still finds it after the trip to the payment page", () => {
    const { win, replaced } = fakeWindow("/pay?result=success", { [PAY_TOKEN_KEY]: TOKEN });
    expect(readPayArrival(win)).toEqual({ token: TOKEN, returned: "success" });
    expect(replaced).toEqual([]);
  });

  it("knows a return without a stored token from a bare visit", () => {
    expect(readPayArrival(fakeWindow("/pay?result=success").win)).toEqual({ token: null, returned: "success" });
    expect(readPayArrival(fakeWindow("/pay?result=other").win)).toEqual({ token: null, returned: null });
    expect(readPayArrival(fakeWindow("/pay").win)).toEqual({ token: null, returned: null });
  });

  it("a new link replaces the old one and its return hint", () => {
    const { win, held, replaced } = fakeWindow(`/pay?result=cancel#${TOKEN}`, { [PAY_TOKEN_KEY]: "older-token" });
    expect(readPayArrival(win)).toEqual({ token: TOKEN, returned: null });
    expect(held[PAY_TOKEN_KEY]).toBe(TOKEN);
    expect(replaced).toEqual(["/pay"]);
  });

  it("a damaged link never falls back to another booking", () => {
    const { win, held, replaced } = fakeWindow("/pay#%E0%A4%A", { [PAY_TOKEN_KEY]: TOKEN });
    expect(readPayArrival(win).token).toBeNull();
    expect(held).toEqual({});
    expect(replaced).toEqual(["/pay"]);
  });

  it("works from memory when storage is blocked, and still clears the address bar", () => {
    const { win, replaced } = fakeWindow(`/pay#${TOKEN}`, {}, "blocked");
    expect(readPayArrival(win).token).toBe(TOKEN);
    expect(replaced).toEqual(["/pay"]);
  });
});
