import { renderInvoiceLayout } from "../layout/invoice";
import { PlainWriter } from "../layout/plain";
import { fiscalView, type FiscalParty, type FiscalSnapshot, type FiscalView } from "./snapshot";

/**
 * Fiscal document renderer: a snapshot in, PDF bytes out (doc 93 §4, §5.1,
 * §5.3; owner answer O1: one combined "Tax invoice / Receipt" marked PAID).
 *
 * The layout is a replaceable part (`FiscalLayout`). Every new document is
 * issued and drawn with `activeFiscalLayout`: today invoice layout 2
 * (`invoiceFiscalLayout`, the 21st.dev-based design of spec 126, G2). The
 * plain structural layout (`plainFiscalLayout`, version 1, marked
 * "SPECIMEN — layout pending owner design") stays selectable: a stored file
 * row says which layout drew it (`templateVersion`), and a re-draw (a lost
 * object, an erasure) uses that same layout (`fiscalLayoutFor`). Numbering,
 * snapshots and VAT never move with a layout.
 *
 * Deterministic: the same snapshot gives the same bytes (fixed dates, no
 * random ids), so a re-draw after a lost object has the same checksum.
 */

export interface FiscalLayout {
  templateVersion: number;
  /**
   * False for the plain "SPECIMEN — layout pending owner design" layout: while the active layout is not production
   * ready, a production document is refused (`layout_pending`, review finding 5).
   */
  productionReady: boolean;
  render(view: FiscalView, opts: { date: Date }): Promise<{ bytes: Uint8Array; replacedChars: number }>;
}

export const plainFiscalLayout: FiscalLayout = {
  templateVersion: 1,
  productionReady: false,
  async render(view, opts) {
    const w = await PlainWriter.create({ title: view.metaTitle, bands: view.bands, date: opts.date, subject: view.title, keywords: ["OUTLYY", view.number] });
    w.heading(view.title, 18);
    w.fields([
      [view.numberLabel, view.number],
      ["Date", view.issueDate],
      ...(view.statusWord ? ([["Status", view.statusWord]] as [string, string][]) : []),
    ]);
    w.rule();
    w.text("SELLER", { bold: true, size: 9, muted: true });
    w.fields(view.seller);
    w.gap(4);
    w.text("BOOKING", { bold: true, size: 9, muted: true });
    w.fields(view.booking);
    w.rule();
    w.table(view.columns, view.rows);
    w.fields(view.totals, { labelWidth: 300 });
    w.gap(6);
    for (const n of view.notes) w.text(n, { size: 9 });
    w.finish(view.footer);
    return { bytes: await w.save(), replacedChars: w.replacedChars };
  },
};

/** Invoice layout 2: the production design (spec 126; owner decision G2, 30 Nov 2026). */
export const invoiceFiscalLayout: FiscalLayout = {
  templateVersion: 2,
  productionReady: true,
  render: renderInvoiceLayout,
};

/** The layout every new fiscal document is issued with and drawn by. */
export const activeFiscalLayout: FiscalLayout = invoiceFiscalLayout;

const FISCAL_LAYOUTS: readonly FiscalLayout[] = [plainFiscalLayout, invoiceFiscalLayout];

/** The layout that drew a stored file (its `templateVersion`), or null for a version this build does not know. */
export function fiscalLayoutFor(templateVersion: number): FiscalLayout | null {
  return FISCAL_LAYOUTS.find((l) => l.templateVersion === templateVersion) ?? null;
}

export async function renderFiscalPdf(
  snapshot: FiscalSnapshot,
  party: FiscalParty | null,
  layout: FiscalLayout = activeFiscalLayout,
  /** Specimens only: bands printed first on every page ("SPECIMEN — not valid for entry"). */
  extraBands: readonly string[] = [],
): Promise<{ bytes: Uint8Array; replacedChars: number; templateVersion: number }> {
  const base = fiscalView(snapshot, party);
  const view = { ...base, bands: [...extraBands, ...base.bands], metaTitle: extraBands.length ? `SPECIMEN ${base.metaTitle}` : base.metaTitle };
  const out = await layout.render(view, { date: new Date(snapshot.issuedAt) });
  return { ...out, templateVersion: layout.templateVersion };
}
