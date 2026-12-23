import { describe, expect, it } from "vitest";
import { splitDiscount, splitInclusive, totalsOf, VAT_RULE, type VatCategory } from "../../../domain/vat";
import { validatePdf } from "../../pdf";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { activeFiscalLayout, fiscalLayoutFor, invoiceFiscalLayout, plainFiscalLayout, renderFiscalPdf } from "../fiscal/render";
import { fiscalView, isFiscalSnapshot, refundReasonLabel, dubaiIsoDate, type FiscalLine, type FiscalSeller, type FiscalSnapshot } from "../fiscal/snapshot";
import { LAYOUT_PENDING_BAND, toWinAnsi } from "../layout/plain";
import { INVOICE_LAYOUT_PRODUCER } from "../layout/invoice";
import { LOCKUP_LETTERS_PATH, LOCKUP_RING_PATH, LOCKUP_STUB_PATH, LOCKUP_WORD_RING_PATH } from "../layout/brand-marks";
import { isRealSellerText, isRealTrn, sellerFrom } from "../fiscal/seller";
import { pdfText } from "./pdf-text";

/**
 * Group C fiscal renderer (doc 93 §1.2, §5.1, §5.3; O1 one combined
 * "Tax invoice / Receipt" marked PAID; O4 no provider id; O5 no INR line).
 * Synthetic values only.
 */

function line(id: string, gross: bigint, over: Partial<FiscalLine> = {}): FiscalLine {
  const s = splitInclusive(gross, "standard");
  return { orderItemId: id, description: "Specimen Desert Safari", variant: "Standard", serviceDate: "2027-02-20", guests: "2 adults", vatCategory: "standard", rateLabel: "5%", rateBasisPoints: 500, discountMinor: "0", netMinor: String(s.netMinor), vatMinor: String(s.vatMinor), grossMinor: String(s.grossMinor), ...over };
}

function snapshot(over: Partial<FiscalSnapshot> = {}): FiscalSnapshot {
  const lines = over.lines ?? [line("a", 40000n), line("b", 2000n, { description: "Specimen Monorail Ticket", variant: null })];
  const t = totalsOf(lines.map((l) => ({ grossMinor: BigInt(l.grossMinor), netMinor: BigInt(l.netMinor), vatMinor: BigInt(l.vatMinor), category: l.vatCategory })));
  return {
    docType: "tax_invoice",
    displayNumber: "TEST-INV-000123",
    environment: "test",
    issuedAt: "2027-02-14T10:05:00.000Z",
    supplyDate: "2027-02-14",
    currency: "AED",
    orderReference: "OUT-000000",
    seller: { legalName: "[Legal name]", tradingName: "OUTLYY", trn: "[TRN]", address: "[Registered address]", licence: null, supportEmail: "support@example.com", phone: null, placeholder: true },
    lines,
    totals: { netMinor: String(t.netMinor), vatMinor: String(t.vatMinor), grossMinor: String(t.grossMinor), byRate: t.byRate.map((r) => ({ label: r.label, basisPoints: r.basisPoints, netMinor: String(r.netMinor), vatMinor: String(r.vatMinor) })) },
    moneyAt: "2027-02-14T10:05:00.000Z",
    paymentMethodLabel: "Card",
    refersTo: null,
    refundReasonLabel: null,
    vatRule: VAT_RULE,
    vatRuleConfirmed: false,
    templateVersion: 1,
    ...over,
  };
}

describe("fiscal PDF (snapshot, view, and the active layout)", () => {
  it("the plain layout (version 1) draws the combined Tax Invoice / Receipt (A3) marked PAID, byte-stable, accepted by the strict validator", async () => {
    const a = await renderFiscalPdf(snapshot(), { buyerName: "Asha Specimen" }, plainFiscalLayout);
    const b = await renderFiscalPdf(snapshot(), { buyerName: "Asha Specimen" }, plainFiscalLayout);
    expect(Buffer.compare(Buffer.from(a.bytes), Buffer.from(b.bytes))).toBe(0);
    expect(validatePdf(a.bytes, { maxBytes: 10 * 1024 * 1024 }).ok).toBe(true);
    expect(a.templateVersion).toBe(1);
    const [text] = await pdfText(a.bytes);
    for (const s of ["Tax Invoice / Receipt", "TEST-INV-000123", "PAID", "OUT-000000", "Asha Specimen", "[Legal name]", "[TRN]", "Total excluding VAT", "VAT 5%", "AED 420.00", "AED 20.00", "380.95", "19.05", "It is not your entry ticket", LAYOUT_PENDING_BAND]) {
      expect(text, s).toContain(s);
    }
  });

  it("every page of the plain layout says what it is: layout pending, TEST, VAT unconfirmed, placeholder seller", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => line(`l${i}`, 1000n + BigInt(i), { description: `Specimen line ${i} with a fairly long activity title that wraps onto a second line` }));
    const out = await renderFiscalPdf(snapshot({ lines }), null, plainFiscalLayout);
    const pages = await pdfText(out.bytes);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) {
      expect(p).toContain(LAYOUT_PENDING_BAND);
      expect(p).toContain("TEST — not a tax invoice");
      expect(p).toContain("UNCONFIRMED");
      expect(p).toContain("placeholders");
      expect(p).toMatch(/Page \d+ of \d+/);
    }
  });

  it("prints no provider id, no INR value, no net cost or margin", async () => {
    const out = await renderFiscalPdf(snapshot(), { buyerName: "Asha Specimen" });
    const text = (await pdfText(out.bytes)).join("\n");
    expect(text).not.toMatch(/₹|INR|pi_|ch_|re_|stripe|margin|net cost/i);
    const v = fiscalView(snapshot(), null);
    expect(JSON.stringify(v)).not.toMatch(/INR|stripe|margin/i);
    expect(v.booking.find(([k]) => k === "Customer")).toBeUndefined();
  });

  it("a credit note names its invoice, the reason in plain words, and the VAT credited", async () => {
    const cn = snapshot({
      docType: "tax_credit_note",
      displayNumber: "TEST-CN-000007",
      lines: [line("a", 30000n, { note: "Partial refund" })],
      refersTo: { displayNumber: "TEST-INV-000123", issuedAt: "2027-02-14T10:05:00.000Z" },
      refundReasonLabel: refundReasonLabel("customer_cancel_request"),
      moneyAt: "2027-02-18T08:00:00.000Z",
    });
    const [text] = await pdfText((await renderFiscalPdf(cn, { buyerName: null })).bytes);
    for (const s of ["Tax Credit Note", "TEST-CN-000007", "TEST-INV-000123", "Cancelled by the guest", "Partial refund", "Total credited", "Of which VAT", "Refunded to the original card"]) expect(text, s).toContain(s);
    expect(text).not.toContain("PAID ");
  });

  it("shows the discount column only when a line has a discount", () => {
    expect(fiscalView(snapshot(), null).columns.map((c) => c.label)).not.toContain("Discount");
    const v = fiscalView(snapshot({ lines: [line("a", 36000n, { discountMinor: "4000" })] }), null);
    expect(v.columns.map((c) => c.label)).toContain("Discount");
    expect(v.rows[0]).toContain("40.00");
  });

  it("A5: a discount is its own negative line, drawn and totalled; a snapshot never has a negative item line", async () => {
    const item = line("a", 40000n);
    const d = splitDiscount(4000n, "standard");
    const disc: FiscalLine = { ...item, lineKind: "discount", description: "Discount", variant: "Specimen Desert Safari", guests: "", netMinor: String(d.netMinor), vatMinor: String(d.vatMinor), grossMinor: String(d.grossMinor) };
    const snap = snapshot({ lines: [{ ...item, lineKind: "item" }, disc] });
    expect(isFiscalSnapshot(snap)).toBe(true);
    expect(snap.totals).toMatchObject({ grossMinor: "36000", vatMinor: "1715" });
    const [text] = await pdfText((await renderFiscalPdf(snap, null)).bytes);
    for (const s of ["Discount", "-40.00", "-1.90", "AED 360.00", "AED 17.15"]) expect(text, s).toContain(s);
    expect(isFiscalSnapshot(snapshot({ lines: [{ ...item, grossMinor: "-1" }] }))).toBe(false);
    expect(isFiscalSnapshot(snapshot({ lines: [{ ...disc, grossMinor: "1" }] }))).toBe(false);
  });

  it("A6: an exempt line carries no VAT and says Exempt on the line and in the totals", async () => {
    const exempt = (id: string, gross: bigint): FiscalLine => {
      const cat: VatCategory = "exempt";
      const sp = splitInclusive(gross, cat);
      return { ...line(id, gross), description: "Specimen Monorail Ticket", variant: null, vatCategory: cat, rateLabel: "Exempt", rateBasisPoints: 0, netMinor: String(sp.netMinor), vatMinor: String(sp.vatMinor), grossMinor: String(sp.grossMinor) };
    };
    const mixed = fiscalView(snapshot({ lines: [line("a", 40000n), exempt("b", 2000n)] }), null);
    expect(mixed.rows[1]).toContain("Exempt");
    expect(mixed.totals).toContainEqual(["Exempt supplies, no VAT", "AED 20.00"]);
    expect(mixed.totals).toContainEqual(["VAT 5%", "AED 19.05"]);
    const only = fiscalView(snapshot({ lines: [exempt("b", 2000n)] }), null);
    expect(only.totals.find(([k]) => k.startsWith("VAT "))).toBeUndefined();
    expect(only.notes).toContain("All amounts in UAE dirhams (AED). No VAT is charged on this document.");
    const [text] = await pdfText((await renderFiscalPdf(snapshot({ lines: [exempt("b", 2000n)] }), null)).bytes);
    expect(text).toContain("Exempt");
  });

  it("review 109c N6: an erased buyer prints a neutral line, never a marker or the old name", () => {
    const v = fiscalView(snapshot(), { buyerName: null, erased: true });
    expect(v.booking).toContainEqual(["Customer", "Private customer"]);
    expect(JSON.stringify(v)).not.toMatch(/deleted-/);
  });

  it("C-P2: a full tax invoice is headed Tax Invoice and prints the buyer's name, address and TRN; its cancelling credit note says no money was refunded", async () => {
    const trn = ["1", "0".repeat(13), "7"].join("");
    const full = snapshot({ displayNumber: "TEST-INV-000124", invoiceType: "full", reissue: { kind: "full", replacesNumber: "TEST-INV-000123", cancelledBy: "TEST-CN-000009" } });
    const v = fiscalView(full, { buyerName: "Specimen Trading LLC", buyerTrn: trn, buyerAddress: "Specimen Tower, Dubai" });
    expect(v.title).toBe("Tax Invoice");
    expect(v.booking).toEqual(expect.arrayContaining([["Customer", "Specimen Trading LLC"], ["Customer address", "Specimen Tower, Dubai"], ["Customer TRN", trn]]));
    expect(v.booking).toContainEqual(["Replaces", "Simplified tax invoice TEST-INV-000123, cancelled by credit note TEST-CN-000009"]);
    const [text] = await pdfText((await renderFiscalPdf(full, { buyerName: "Specimen Trading LLC", buyerTrn: trn, buyerAddress: "Specimen Tower, Dubai" })).bytes);
    for (const t of ["Tax Invoice", "Specimen Trading LLC", trn, "Date of supply", "PAID"]) expect(text, t).toContain(t);
    const cancel = fiscalView(
      snapshot({ docType: "tax_credit_note", displayNumber: "TEST-CN-000009", refersTo: { displayNumber: "TEST-INV-000123", issuedAt: "2027-02-14T10:05:00.000Z" }, refundReasonLabel: "Reissued as a full tax invoice", reissue: { kind: "cancel", replacementNumber: "TEST-INV-000124" } }),
      { buyerName: "Asha Specimen" },
    );
    expect(cancel.notes[0]).toBe("Cancels simplified tax invoice TEST-INV-000123, reissued as full tax invoice TEST-INV-000124.");
    expect(cancel.notes).toContain("No money was refunded.");
    expect(cancel.notes.join(" ")).not.toMatch(/Refunded to/);
  });

  it("C-P1: an INR-paid line keeps its INR source for audit, but nothing INR is printed", async () => {
    const src = { currency: "INR" as const, grossMinor: "919540", aedPerInr: "0.04350000", rateDate: "2027-02-14", rateSource: "CBUAE" as const };
    const snap = snapshot({ lines: [line("a", 40000n, { source: src })], fx: { from: "INR", aedPerInr: "0.04350000", rateDate: "2027-02-14", source: "CBUAE" } });
    expect(isFiscalSnapshot(snap)).toBe(true);
    const text = (await pdfText((await renderFiscalPdf(snap, null)).bytes)).join("\n");
    expect(text).not.toMatch(/INR|9,195|0\.0435|CBUAE/);
    expect(text).toContain("AED 400.00");
  });

  it("replaces characters the standard font cannot draw, and counts them for staff", async () => {
    expect(toWinAnsi("Asha Specimen")).toEqual({ text: "Asha Specimen", replaced: 0 });
    expect(toWinAnsi("आशा 😀")).toEqual({ text: "??? ?", replaced: 4 });
    const out = await renderFiscalPdf(snapshot(), { buyerName: "आशा Specimen" });
    expect(out.replacedChars).toBe(3);
    expect(validatePdf(out.bytes, { maxBytes: 10 * 1024 * 1024 }).ok).toBe(true);
    // The same count as the plain layout for the same snapshot.
    expect((await renderFiscalPdf(snapshot(), { buyerName: "आशा Specimen" }, plainFiscalLayout)).replacedChars).toBe(3);
  });

  it("checks a stored snapshot before drawing", () => {
    expect(isFiscalSnapshot(snapshot())).toBe(true);
    expect(isFiscalSnapshot({ ...snapshot(), currency: "INR" })).toBe(false);
    expect(isFiscalSnapshot({ ...snapshot(), lines: [] })).toBe(false);
    expect(isFiscalSnapshot({ ...snapshot(), lines: [{ ...line("a", 1n), vatCategory: "vat5" }] })).toBe(false);
    expect(isFiscalSnapshot(null)).toBe(false);
  });

  it("a credit note's reason line is printed whole on its own line, never split by wrapping", async () => {
    const cn = snapshot({
      docType: "tax_credit_note",
      displayNumber: "TEST-CN-000008",
      lines: [line("a", 30000n, { description: "Specimen Desert Safari with a long enough title to wrap in the column", note: "Partial refund" })],
      refersTo: { displayNumber: "TEST-INV-000123", issuedAt: "2027-02-14T10:05:00.000Z" },
      refundReasonLabel: refundReasonLabel("customer_cancel_request"),
    });
    const [text] = await pdfText((await renderFiscalPdf(cn, null)).bytes);
    expect(text.split("\n")).toContain("Partial refund");
    expect(fiscalView(cn, null).rows[0][0]).toMatch(/\nPartial refund$/);
  });

  it("the plain layout is not a production layout (finding 5); the active layout is invoice layout 2, and a stored version picks its own layout", async () => {
    expect(plainFiscalLayout).toMatchObject({ templateVersion: 1, productionReady: false });
    expect(invoiceFiscalLayout).toMatchObject({ templateVersion: 2, productionReady: true });
    expect(activeFiscalLayout).toBe(invoiceFiscalLayout);
    expect(fiscalLayoutFor(1)).toBe(plainFiscalLayout);
    expect(fiscalLayoutFor(2)).toBe(invoiceFiscalLayout);
    expect(fiscalLayoutFor(99)).toBeNull();
    expect((await renderFiscalPdf(snapshot(), null)).templateVersion).toBe(2);
  });

  it("seller details: stand-ins and malformed values count as placeholders (finding 18)", () => {
    // TRN-shaped values are built at run time (the public CI copy is scanned for long digit runs).
    const trn = ["1", "0".repeat(13), "3"].join("");
    const real = { FISCAL_SELLER_LEGAL_NAME: "Specimen Legal Name LLC", FISCAL_SELLER_TRN: trn, FISCAL_SELLER_ADDRESS: "Specimen Street, Dubai" };
    expect(sellerFrom(real).placeholder).toBe(false);
    expect(sellerFrom({}).placeholder).toBe(true);
    for (const name of ["TBC", "tbd", "[Legal name]", "N/A", "xxx", "Placeholder", "ab", "1234"]) {
      expect(isRealSellerText(name, 3), name).toBe(false);
      expect(sellerFrom({ ...real, FISCAL_SELLER_LEGAL_NAME: name }).placeholder, name).toBe(true);
    }
    expect(sellerFrom({ ...real, FISCAL_SELLER_ADDRESS: "Dubai" }).placeholder).toBe(true);
    expect(isRealTrn("0".repeat(15))).toBe(false);
    expect(isRealTrn(trn.slice(1))).toBe(false);
    expect(isRealTrn(trn)).toBe(true);
    expect(sellerFrom({ ...real, FISCAL_SELLER_TRN: "1".repeat(15) }).placeholder).toBe(true);
    expect(sellerFrom({ ...real, FISCAL_SELLER_LICENCE: "1234567" }).licence).toBe("1234567");
  });

  it("dates are Dubai calendar dates", () => {
    expect(dubaiIsoDate(new Date("2027-02-14T20:30:00Z"))).toBe("2027-02-15");
    expect(dubaiIsoDate(new Date("2027-02-14T19:59:00Z"))).toBe("2027-02-14");
  });
});

/**
 * Invoice layout 2 (spec 126; owner decision G2): the 21st.dev "Invoice Line Items Table" pattern, drawn with pdf-lib.
 * Synthetic values only; TRN-shaped values are built at run time.
 */
describe("fiscal PDF (invoice layout 2)", () => {
  const sellerTrn = ["1", "0".repeat(13), "3"].join("");
  const seller: FiscalSeller = {
    legalName: "Specimen Seller Tourism LLC",
    tradingName: "OUTLYY",
    trn: sellerTrn,
    address: "Office 000, Specimen Building, Dubai",
    licence: "SPECIMEN-000000",
    supportEmail: "support@example.com",
    phone: null,
    placeholder: false,
  };
  const render = (snap: FiscalSnapshot, party: Parameters<typeof renderFiscalPdf>[1] = null, bands: string[] = []) => renderFiscalPdf(snap, party, invoiceFiscalLayout, bands);
  /** Asserts the strings appear in this order in the text. */
  const inOrder = (text: string, items: string[]) => {
    let at = 0;
    for (const item of items) {
      const i = text.indexOf(item, at);
      expect(i, `${item} after offset ${at}`).toBeGreaterThanOrEqual(0);
      at = i + item.length;
    }
  };
  const manyLines = (n: number) => Array.from({ length: n }, (_, i) => line(`l${i}`, 1000n + BigInt(i) * 100n, { description: `Specimen line ${String(i).padStart(2, "0")} with a fairly long activity title that wraps zq${String(i).padStart(2, "0")}` }));

  it("the same snapshot gives the same bytes; the strict validator accepts it; the metadata names the layout", async () => {
    const a = await render(snapshot({ seller }), { buyerName: "Asha Specimen" });
    const b = await render(snapshot({ seller }), { buyerName: "Asha Specimen" });
    expect(Buffer.compare(Buffer.from(a.bytes), Buffer.from(b.bytes))).toBe(0);
    expect(a.templateVersion).toBe(2);
    expect(validatePdf(a.bytes, { maxBytes: 10 * 1024 * 1024 }).ok).toBe(true);
    const doc = await PDFDocument.load(a.bytes, { updateMetadata: false });
    expect(doc.getProducer()).toBe(INVOICE_LAYOUT_PRODUCER);
    expect(doc.getTitle()).toBe("TEST Tax Invoice / Receipt TEST-INV-000123");
    expect(doc.getCreationDate()?.toISOString()).toBe("2027-02-14T10:05:00.000Z");
    expect(doc.getPageCount()).toBe(1);
  });

  it("prints every required field, in reading order: header, seller, booking, lines, totals, payment line, notes, footer", async () => {
    const [text] = await pdfText((await render(snapshot({ seller, environment: "production", vatRuleConfirmed: true }), { buyerName: "Asha Specimen" })).bytes);
    inOrder(text, [
      "Tax Invoice / Receipt",
      "No.",
      "TEST-INV-000123",
      "Date of issue",
      "14 Feb 2027",
      "PAID",
      "SELLER",
      "Specimen Seller Tourism LLC",
      "Trading as",
      "OUTLYY",
      "Office 000, Specimen Building, Dubai",
      "TRN",
      sellerTrn,
      "Licence",
      "SPECIMEN-000000",
      "BOOKING",
      "Booking reference",
      "OUT-000000",
      "Customer",
      "Asha Specimen",
      "Date of supply",
      "14 Feb 2027",
      "Description",
      "Gross",
      "Specimen Desert Safari",
      "20 Feb 2027",
      "2 adults",
      "5%",
      "380.95",
      "19.05",
      "400.00",
      "Specimen Monorail Ticket",
      "Total excluding VAT",
      "AED 400.00",
      "VAT 5%",
      "AED 20.00",
      "Total",
      "AED 420.00",
      "PAID 14 Feb 2027, 14:05 Dubai time, card.",
      "All amounts in UAE dirhams (AED). Prices include VAT where it is charged.",
      "It is not your entry ticket",
      `Specimen Seller Tourism LLC · TRN ${sellerTrn}`,
      "Page 1 of 1",
      "Questions: support@example.com",
    ]);
    // A production document with a confirmed rule and real seller details carries no band, and never the plain layout's.
    expect(text).not.toMatch(/SPECIMEN —|TEST —|UNCONFIRMED|placeholders/);
  });

  it("a tax credit note: CREDITED, the invoice it credits, the reason, the refund line and the VAT credited", async () => {
    const cn = snapshot({
      seller,
      docType: "tax_credit_note",
      displayNumber: "TEST-CN-000007",
      lines: [line("a", 30000n, { note: "Partial refund" })],
      refersTo: { displayNumber: "TEST-INV-000123", issuedAt: "2027-02-14T10:05:00.000Z" },
      refundReasonLabel: refundReasonLabel("customer_cancel_request"),
      issuedAt: "2027-02-18T08:02:00.000Z",
      moneyAt: "2027-02-18T08:00:00.000Z",
    });
    const [text] = await pdfText((await render(cn, { buyerName: null })).bytes);
    inOrder(text, ["Tax Credit Note", "TEST-CN-000007", "18 Feb 2027", "CREDITED", "Credit against", "TEST-INV-000123 dated 14 Feb", "Reason", "Cancelled by the guest", "Specimen Desert Safari", "Partial refund", "Total excluding VAT", "Total credited", "AED 300.00", "Of which VAT", "AED 14.29", "Refunded to the original card on 18 Feb 2027.", "Banks usually show a refund"]);
    expect(text.split("\n")).toContain("Partial refund");
    expect(text).not.toContain("PAID");
    expect(text).not.toContain("Date of supply");
  });

  it("a full Tax Invoice for a VAT-registered buyer prints the buyer's name, address and TRN and the invoice it replaces", async () => {
    const trn = ["1", "0".repeat(13), "7"].join("");
    const full = snapshot({ seller, displayNumber: "TEST-INV-000124", invoiceType: "full", reissue: { kind: "full", replacesNumber: "TEST-INV-000123", cancelledBy: "TEST-CN-000009" } });
    const [text] = await pdfText((await render(full, { buyerName: "Specimen Trading LLC", buyerTrn: trn, buyerAddress: "Specimen Tower, Dubai" })).bytes);
    expect(text.split("\n")[0]).toBe("TEST — not a tax invoice, not a receipt");
    expect(text).not.toContain("Tax Invoice / Receipt");
    inOrder(text, ["Tax Invoice", "TEST-INV-000124", "PAID", "Customer", "Specimen Trading LLC", "Customer address", "Specimen Tower, Dubai", "Customer TRN", trn, "Date of supply", "Replaces"]);
    // The "Replaces" value wraps in its column; read back as one sentence.
    expect(text.replace(/\n/g, " ")).toContain("Replaces Simplified tax invoice TEST-INV-000123, cancelled by credit note TEST-CN-000009");
  });

  it("a long document breaks across pages: bands first and a continuation header on every page, the table header repeated, rows never split, Page i of n", async () => {
    const lines = manyLines(45);
    const out = await render(snapshot({ lines }), { buyerName: "Asha Specimen" });
    const pages = await pdfText(out.bytes);
    expect(pages.length).toBeGreaterThan(1);
    const bands = ["TEST — not a tax invoice, not a receipt", "VAT rules UNCONFIRMED — owner-approved, accountant sign-off pending", "Seller details are placeholders — not supplied yet"];
    pages.forEach((p, i) => {
      // The bands are the first text of every page, in order.
      expect(p.split("\n").slice(0, 3)).toEqual(bands);
      expect(p).not.toContain(LAYOUT_PENDING_BAND);
      expect(p).toContain("Description");
      expect(p).toContain("Gross");
      expect(p).toContain("[Legal name] · TRN [TRN]");
      expect(p).toContain(`Page ${i + 1} of ${pages.length}`);
      expect(p).toContain("Questions: support@example.com");
      if (i > 0) inOrder(p, ["Tax Invoice / Receipt", "TEST-INV-000123", "continued", "Description"]);
      else {
        expect(p).not.toContain("continued");
        expect(p).toContain("SELLER");
      }
    });
    // Seller and Booking blocks are on page 1 only.
    for (const p of pages.slice(1)) expect(p).not.toContain("SELLER");
    // Every row is drawn once, whole, on one page: its description wraps, and the cell's last line (the row's own
    // "zqNN" word) follows its first line on the same page, before the row's next cell (the service date).
    const all = pages.join("\n");
    lines.forEach((_, i) => {
      const n = String(i).padStart(2, "0");
      const holding = pages.filter((p) => p.includes(`Specimen line ${n} `));
      expect(holding, `line ${n}`).toHaveLength(1);
      const p = holding[0];
      const start = p.indexOf(`Specimen line ${n} `);
      const cell = p.slice(start, p.indexOf("20 Feb 2027", start));
      expect(cell.split("\n").length, `line ${n} wraps`).toBeGreaterThan(1);
      expect(cell, `line ${n} whole`).toContain(`zq${n}`);
      expect(all.split(`zq${n}`), `zq${n} once`).toHaveLength(2);
    });
    expect(all.match(/Specimen line \d\d /g)).toHaveLength(45);
    // Totals and the payment line stay together on one page, after the last row.
    inOrder(all, ["Specimen line 44", "Total excluding VAT", "Total", "PAID 14 Feb 2027"]);
    const totalsPage = pages.find((p) => p.includes("Total excluding VAT"));
    expect(totalsPage).toContain("PAID 14 Feb 2027");
    expect(validatePdf(out.bytes, { maxBytes: 10 * 1024 * 1024 }).ok).toBe(true);
  });

  it("counts each replaced character once, however many pages repeat the string", async () => {
    const out = await render(snapshot({ lines: manyLines(45) }), { buyerName: "आशा Specimen" }, ["SPECIMEN ✓ synthetic"]);
    const pages = await pdfText(out.bytes);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p).toContain("SPECIMEN ? synthetic");
    // 3 in the buyer name, 1 in the band printed on every page.
    expect(out.replacedChars).toBe(4);
    // A column label repeated with the table header on every page is counted once too.
    const view = fiscalView(snapshot({ lines: manyLines(45) }), null);
    view.columns[0] = { ...view.columns[0], label: "Description ✓" };
    const direct = await invoiceFiscalLayout.render(view, { date: new Date("2027-02-14T10:05:00.000Z") });
    expect((await pdfText(direct.bytes)).filter((p) => p.includes("Description ?")).length).toBeGreaterThan(1);
    expect(direct.replacedChars).toBe(1);
  });

  it("draws the 8-column table when a line carries a discount, and a discount line with negative amounts", async () => {
    const item = line("a", 36000n, { discountMinor: "4000" });
    const d = splitDiscount(4000n, "standard");
    const disc: FiscalLine = { ...line("a", 40000n), lineKind: "discount", description: "Discount", variant: "Specimen Desert Safari", guests: "", netMinor: String(d.netMinor), vatMinor: String(d.vatMinor), grossMinor: String(d.grossMinor) };
    const [text] = await pdfText((await render(snapshot({ lines: [item, disc] }), null)).bytes);
    inOrder(text, ["Description", "Service date", "Guests", "VAT", "Discount", "Net", "VAT amt", "Gross", "Specimen Desert Safari", "40.00", "342.86", "17.14", "360.00", "Discount", "-38.10", "-1.90", "-40.00", "Total"]);
  });

  it("every page is drawn by this layout: no plain-layout band, no watermark", async () => {
    const pages = await pdfText((await render(snapshot({ lines: manyLines(45) }), null)).bytes);
    for (const p of pages) expect(p).not.toContain("layout pending");
  });

  it("the logo is the lockup's own vector path data (public/brand/outlyy-voucher-lockup.svg)", () => {
    const svg = readFileSync(path.resolve(import.meta.dirname, "../../../../../public/brand/outlyy-voucher-lockup.svg"), "utf8");
    const paths = [...svg.matchAll(/<path [^>]*\bd="([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toEqual([LOCKUP_STUB_PATH, LOCKUP_RING_PATH, LOCKUP_WORD_RING_PATH, LOCKUP_LETTERS_PATH]);
    expect(svg).toContain('transform="translate(13.846 9.846) scale(0.69231)"');
    expect(svg).toContain('transform="translate(98.00 49.32) scale(0.04891)"');
    expect(svg).toContain('cx="49" cy="15" r="9"');
    expect(svg).toContain('cx="610" cy="-596" r="126"');
  });
});
