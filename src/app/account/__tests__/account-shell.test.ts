import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCOUNT_TABS, isCurrentTab } from "../_components/account-nav";

/**
 * Account shell and pages (plan 11 package B7-2; preview spec P21 and P22).
 * Server pages with no render harness: the wiring is pinned on the source,
 * comments removed and whitespace collapsed.
 */
const root = process.cwd();
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

describe("account tabs (pick 29, as page links)", () => {
  it("are Overview · Trips · Inquiries · Saved · Profile, in that order", () => {
    expect(ACCOUNT_TABS.map((t) => t.label)).toEqual(["Overview", "Trips", "Inquiries", "Saved", "Profile"]);
    expect(ACCOUNT_TABS.map((t) => t.href)).toEqual(["/account", "/account/bookings", "/account/inquiries", "/saved", "/account/profile"]);
  });

  it("mark Overview only on /account, the others on their path and below", () => {
    expect(isCurrentTab("/account", "/account")).toBe(true);
    expect(isCurrentTab("/account/", "/account")).toBe(true);
    expect(isCurrentTab("/account/bookings", "/account")).toBe(false);
    expect(isCurrentTab("/account/bookings", "/account/bookings")).toBe(true);
    expect(isCurrentTab("/account/inquiries/x", "/account/inquiries")).toBe(true);
    expect(isCurrentTab("/account/bookingsx", "/account/bookings")).toBe(false);
    expect(isCurrentTab("/saved", "/saved")).toBe(true);
    expect(isCurrentTab(null, "/account")).toBe(false);
  });

  it("put Sign out at the end of the tab row, inside the account nav", () => {
    const nav = read("src/app/account/_components/account-nav.tsx");
    expect(nav).toContain('<NavTabs label="Account"');
    expect(nav).toContain("end={<SignOutButton />}");
    const button = read("src/app/account/_components/sign-out-button.tsx");
    expect(button).toContain('type="button"');
    expect(button).toContain("NAV_TAB_ITEM_CLASS");
    expect(button).toContain("logoutCustomer()");
  });
});

describe("account layout (P21)", () => {
  const src = read("src/app/account/layout.tsx");

  it("has one neutral H1 and no sales button or greeting by phone", () => {
    expect(src).toContain('<h1 className="text-[1.75rem] sm:text-3xl">Your account</h1>');
    expect(src).not.toContain("Hello,");
    expect(src).not.toContain("Plan something new");
    expect(src).not.toContain("bg-sun-500");
    expect(src).not.toContain("<SignOutButton");
  });

  it("names how the customer signed in, masked, and offers 'Add your name' while unnamed", () => {
    expect(src).toContain("customer.phoneMasked ?? customer.emailMasked");
    expect(src).not.toContain("customer.email ??");
    expect(src).toContain('href="/account/profile"');
    expect(src).toContain("Add your name");
  });

  it("does not change the session gate", () => {
    expect(src).toContain('await requireCustomer("/account")');
    expect(src).toContain('export const dynamic = "force-dynamic"');
  });
});

describe("account overview (P21)", () => {
  const src = read("src/app/account/page.tsx");

  it("has no quick-link cards, popularity rail or WhatsApp band", () => {
    expect(src).not.toMatch(/ActivityCard|getActivities|WhatsAppCard|Worth a look|SectionHeading|SUPPORT_HOURS_SHORT/);
    expect(src).not.toContain("card-hover");
  });

  it("shows one welcome block for a new account, illustration capped at 200px, one action", () => {
    expect(src).toContain("const isNew = orders.length === 0 && inquiries.length === 0;");
    expect(src).toContain('title="Nothing booked yet."');
    expect(src).toContain('action={<ButtonLink href="/search">Browse experiences</ButtonLink>}');
    expect(src).not.toMatch(/secondary=/);
    expect(src).toContain('className="sm:[&_img]:max-w-[200px]"');
  });

  it("shows the next trip and the open inquiry as rows, then one Help link", () => {
    expect(src).toContain("<OrderRow order={nextTrip}");
    expect(src).toContain("<InquiryRow inquiry={nextInquiry} />");
    expect(src).toContain("Next trip");
    expect(src).toContain("Open inquiry");
    expect(src.match(/href="\/support"/g)).toHaveLength(1);
  });
});

describe("trips (P22)", () => {
  const src = read("src/app/account/bookings/page.tsx");

  it("prints 'Upcoming' and 'Past trips' only over lists that have rows", () => {
    expect(src).toMatch(/\{upcoming\.length > 0 && \( <section aria-labelledby="upcoming">/);
    expect(src).toMatch(/\{past\.length > 0 && \( <section [\s\S]*?aria-labelledby="past">/);
    expect(src).not.toContain("Nothing here yet.");
  });

  it("has one empty block: illustration at most 200px, 'No trips yet.', 'Browse experiences'", () => {
    expect(src).toContain("{orders.length === 0 && (");
    expect(src).toContain('className="mx-auto h-auto w-full max-w-[200px]"');
    expect(src).toContain("No trips yet.");
    expect(src).toContain('<ButtonLink href="/search">Browse experiences</ButtonLink>');
    expect(src).not.toContain("See my inquiries");
  });

  it("says trips follow the email or number the customer signs in with", () => {
    expect(src).toContain("Trips are linked to the email or number you sign in with. Booked with different details?");
    expect(src).toContain("Find a booking");
    expect(src).not.toContain("the phone you sign in with");
  });

  it("keeps the status projections as they were", () => {
    expect(src).toContain("const MAX_PROJECTIONS = 20;");
    expect(src).toContain("loadCustomerOrderStatusFromCookies(ref).catch(() => null)");
  });
});

describe("inquiries", () => {
  const src = read("src/app/account/inquiries/page.tsx");

  it("prints 'Completed' only when there are closed inquiries", () => {
    expect(src).toMatch(/\{closed\.length > 0 && \( <section className="mt-10" aria-labelledby="closed">/);
    expect(src).not.toContain("Nothing here yet.");
  });

  it("caps the empty-state illustration at 200px and keeps the inquiry cards", () => {
    expect(src).toContain('className="sm:[&_img]:max-w-[200px]"');
    expect(src).toContain('<CustomerInquiryCard inquiry={i} placement="account_inquiries" />');
  });
});

describe("account loading state (P22)", () => {
  it("shows three row skeletons, announced once", () => {
    const src = read("src/app/account/loading.tsx");
    expect(src).toContain('<RowSkeleton count={3} label="Loading your account" />');
  });
});
