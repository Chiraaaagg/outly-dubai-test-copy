import { describe, expect, it } from "vitest";
import { EMAIL_MASK_PLACEHOLDER, maskEmail, maskEmailOrPlaceholder } from "../mask-email";
import { maskEmail as checkoutMaskEmail } from "../checkout-code-channel";
import { maskEmail as signInMaskEmail } from "../customer-auth-options";

/**
 * One email mask everywhere (owner decision): the first character of the
 * local part, "•••", then the domain. The checkout verify card and the
 * sign-in form show "•••" for a non-address; the booking-status projection
 * gets null and lower-cases (src/server/services/order-status.service.ts).
 */

describe("maskEmail (shared core)", () => {
  it("shows one character of the local part and the whole domain", () => {
    expect(maskEmail("traveller@example.test")).toBe("t•••@example.test");
    expect(maskEmail("jo@example.com")).toBe("j•••@example.com");
  });

  it("masks a one-character local part the same way", () => {
    expect(maskEmail("a@example.test")).toBe("a•••@example.test");
  });

  it("returns null for empty and non-address input", () => {
    expect(maskEmail("")).toBeNull();
    expect(maskEmail("   ")).toBeNull();
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail(undefined)).toBeNull();
    expect(maskEmail("not-an-email")).toBeNull();
    expect(maskEmail("@example.test")).toBeNull();
    expect(maskEmail("traveller@")).toBeNull();
    expect(maskEmail("a@exa mple.test")).toBeNull();
    expect(maskEmail(`a@${"d".repeat(121)}`)).toBeNull();
  });

  it("ignores surrounding whitespace", () => {
    expect(maskEmail("  traveller@example.test \n")).toBe("t•••@example.test");
  });

  it("keeps the case unless asked to lower-case", () => {
    expect(maskEmail("Jane.Doe@Example.TEST")).toBe("J•••@Example.TEST");
  });

  it("lower-cases the shown character and the domain on the booking-status path", () => {
    expect(maskEmail("Jane.Doe@Example.TEST", { lowerCase: true })).toBe("j•••@example.test");
    expect(maskEmail(" A@B.test ", { lowerCase: true })).toBe("a•••@b.test");
    expect(maskEmail("no-at-sign", { lowerCase: true })).toBeNull();
  });

  it("shows a whole first character, not half of a surrogate pair", () => {
    expect(maskEmail("😀x@example.test")).toBe("😀•••@example.test");
  });
});

describe("maskEmailOrPlaceholder and the client re-exports", () => {
  it("puts the placeholder in place of null", () => {
    expect(EMAIL_MASK_PLACEHOLDER).toBe("•••");
    expect(maskEmailOrPlaceholder("traveller@example.test")).toBe("t•••@example.test");
    expect(maskEmailOrPlaceholder("not-an-email")).toBe("•••");
  });

  it("is what the checkout and the sign-in form show", () => {
    for (const fn of [checkoutMaskEmail, signInMaskEmail]) {
      expect(fn("traveller@example.test")).toBe("t•••@example.test");
      expect(fn("a@example.test")).toBe("a•••@example.test");
      expect(fn("Traveller@Example.test")).toBe("T•••@Example.test");
      expect(fn("@example.test")).toBe("•••");
      expect(fn("")).toBe("•••");
    }
  });
});
