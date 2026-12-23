/**
 * Invoice layout 2 synthetic specimens (spec 126; owner decision G2: a sample PDF goes to the owner before
 * production).
 *
 *   npx tsx scripts/specimens/invoice-layout.ts [outDir]
 *
 * Writes four labelled SYNTHETIC fiscal PDFs to a git-ignored folder (default `.specimens/invoice-layout/`), drawn
 * with the active fiscal layout:
 *
 *   a. a simplified "Tax Invoice / Receipt", two items and a discount, marked PAID;
 *   b. a "Tax Credit Note" (partial refund);
 *   c. a full "Tax Invoice" for a VAT-registered business buyer, replacing a simplified one;
 *   d. a 45-line invoice that runs over several pages.
 *
 * Everything is fake: the seller is "SPECIMEN Seller Tourism L.L.C." with a made-up TRN, the buyers are "Asha
 * Specimen" and "Specimen Trading LLC", numbers start with SPEC-. Every page carries
 * "SPECIMEN — synthetic data, not a tax document". No database, no network; nothing real is read.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { splitDiscount, splitInclusive, totalsOf, VAT_RULE, vatRateBasisPoints, vatRateLabel, type VatCategory } from "../../src/server/domain/vat";
import { activeFiscalLayout, renderFiscalPdf } from "../../src/server/documents/generated/fiscal/render";
import type { FiscalLine, FiscalSeller, FiscalSnapshot } from "../../src/server/documents/generated/fiscal/snapshot";
import { validatePdf } from "../../src/server/documents/pdf";

const BAND = "SPECIMEN — synthetic data, not a tax document";
const ISSUED = "2027-02-14T10:05:00.000Z";

// TRN-shaped values are built at run time (the public CI copy is scanned for long digit runs).
const fakeTrn = (last: string) => ["1", "0".repeat(13), last].join("");

const seller: FiscalSeller = {
  legalName: "SPECIMEN Seller Tourism L.L.C.",
  tradingName: "OUTLYY",
  trn: fakeTrn("3"),
  address: "Office 000, SPECIMEN Building, Business Bay, Dubai, United Arab Emirates",
  licence: "SPECIMEN-000000",
  supportEmail: "support@example.com",
  phone: null,
  placeholder: false,
};

function line(id: string, description: string, variant: string | null, serviceDate: string, guests: string, grossMinor: bigint, category: VatCategory = "standard"): FiscalLine {
  const sp = splitInclusive(grossMinor, category);
  return { orderItemId: id, lineKind: "item", description, variant, serviceDate, guests, vatCategory: category, rateLabel: vatRateLabel(category), rateBasisPoints: vatRateBasisPoints(category), discountMinor: "0", netMinor: String(sp.netMinor), vatMinor: String(sp.vatMinor), grossMinor: String(sp.grossMinor) };
}

/** A5: an item at its full price, then its discount as its own negative line (as the issue path builds them). */
function discountLine(item: FiscalLine, discountMinor: bigint): FiscalLine[] {
  const d = splitDiscount(discountMinor, item.vatCategory);
  return [item, { ...item, lineKind: "discount", description: "Discount", variant: item.description, guests: "", netMinor: String(d.netMinor), vatMinor: String(d.vatMinor), grossMinor: String(d.grossMinor) }];
}

function totals(lines: FiscalLine[]) {
  const t = totalsOf(lines.map((l) => ({ grossMinor: BigInt(l.grossMinor), netMinor: BigInt(l.netMinor), vatMinor: BigInt(l.vatMinor), category: l.vatCategory })));
  return { netMinor: String(t.netMinor), vatMinor: String(t.vatMinor), grossMinor: String(t.grossMinor), byRate: t.byRate.map((r) => ({ label: r.label, basisPoints: r.basisPoints, netMinor: String(r.netMinor), vatMinor: String(r.vatMinor) })) };
}

function snapshot(partial: Partial<FiscalSnapshot> & Pick<FiscalSnapshot, "docType" | "displayNumber" | "lines">): FiscalSnapshot {
  return {
    environment: "production",
    issuedAt: ISSUED,
    supplyDate: "2027-02-14",
    currency: "AED",
    orderReference: "OUT-SPEC01",
    seller,
    totals: totals(partial.lines),
    moneyAt: ISSUED,
    paymentMethodLabel: "Card",
    refersTo: null,
    refundReasonLabel: null,
    vatRule: VAT_RULE,
    vatRuleConfirmed: true,
    templateVersion: activeFiscalLayout.templateVersion,
    ...partial,
  };
}

async function main() {
  const out = path.resolve(process.argv[2] ?? ".specimens/invoice-layout");
  mkdirSync(out, { recursive: true });
  const written: string[] = [];
  const save = (name: string, bytes: Uint8Array) => {
    const v = validatePdf(bytes, { maxBytes: 10 * 1024 * 1024 });
    if (!v.ok) throw new Error(`${name}: validator refused (${v.reason})`);
    writeFileSync(path.join(out, name), bytes);
    written.push(name);
  };
  const consumer = { buyerName: "Asha Specimen" };

  // a. Simplified "Tax Invoice / Receipt": a tour with a discount and an exempt transport ticket.
  const safari = line("item-1", "Specimen Desert Safari", "Standard, hotel pickup", "2027-02-20", "2 adults", 40000n);
  const monorail = line("item-2", "Specimen Monorail Ticket", null, "2027-02-21", "2 adults", 2000n, "exempt");
  const linesA = [...discountLine(safari, 4000n), monorail];
  save("SPECIMEN-a-tax-invoice-receipt.pdf", (await renderFiscalPdf(snapshot({ docType: "tax_invoice", displayNumber: "SPEC-INV-000001", lines: linesA }), consumer, undefined, [BAND])).bytes);

  // b. Tax credit note: a partial refund of the tour.
  const part = splitInclusive(30000n, "standard");
  const linesB: FiscalLine[] = [{ ...safari, netMinor: String(part.netMinor), vatMinor: String(part.vatMinor), grossMinor: String(part.grossMinor), note: "Partial refund" }];
  save(
    "SPECIMEN-b-tax-credit-note.pdf",
    (
      await renderFiscalPdf(
        snapshot({ docType: "tax_credit_note", displayNumber: "SPEC-CN-000001", lines: linesB, refersTo: { displayNumber: "SPEC-INV-000001", issuedAt: ISSUED }, refundReasonLabel: "Cancelled by the guest", issuedAt: "2027-02-18T08:02:00.000Z", moneyAt: "2027-02-18T08:00:00.000Z" }),
        consumer,
        undefined,
        [BAND],
      )
    ).bytes,
  );

  // c. Full "Tax Invoice" for a VAT-registered business buyer (C-P2), replacing the simplified one.
  const linesC = [line("item-1", "Specimen Desert Safari", "Premium, private car", "2027-02-20", "6 adults", 360000n), line("item-2", "Specimen Dhow Dinner Cruise", "Marina, 20:00", "2027-02-22", "6 adults", 150000n)];
  save(
    "SPECIMEN-c-full-tax-invoice.pdf",
    (
      await renderFiscalPdf(
        snapshot({ docType: "tax_invoice", displayNumber: "SPEC-INV-000003", invoiceType: "full", lines: linesC, issuedAt: "2027-02-15T09:30:00.000Z", reissue: { kind: "full", replacesNumber: "SPEC-INV-000002", cancelledBy: "SPEC-CN-000002" } }),
        { buyerName: "Specimen Trading LLC", buyerTrn: fakeTrn("7"), buyerAddress: "Office 0000, Specimen Tower, Sheikh Zayed Road, Dubai, United Arab Emirates" },
        undefined,
        [BAND],
      )
    ).bytes,
  );

  // d. 45 lines across several pages, with a few discounts and exempt tickets.
  const names = ["Specimen Desert Safari", "Specimen Burj Observation Deck", "Specimen Dhow Dinner Cruise", "Specimen Monorail Ticket", "Specimen Aquarium Entry with a long title that wraps onto a second line", "Specimen Museum of the Future"];
  const linesD: FiscalLine[] = [];
  for (let i = 0; linesD.length < 45; i++) {
    const exempt = i % 6 === 3;
    const item = line(`item-${i}`, names[i % names.length], exempt ? null : `Option ${(i % 4) + 1}`, `2027-03-${String((i % 28) + 1).padStart(2, "0")}`, i % 5 === 0 ? "2 adults, 2 children" : `${(i % 3) + 1} adults`, 5000n + BigInt(i) * 1375n, exempt ? "exempt" : "standard");
    if (i % 9 === 4 && linesD.length < 44) linesD.push(...discountLine(item, 1000n));
    else linesD.push(item);
  }
  save("SPECIMEN-d-multi-page-invoice.pdf", (await renderFiscalPdf(snapshot({ docType: "tax_invoice", displayNumber: "SPEC-INV-000004", lines: linesD }), consumer, undefined, [BAND])).bytes);

  console.log(`Wrote ${written.length} synthetic specimens to ${out}:\n${written.map((w) => `  ${w}`).join("\n")}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
