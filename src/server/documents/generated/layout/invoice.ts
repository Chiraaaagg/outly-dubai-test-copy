import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb, type Color } from "@cantoo/pdf-lib";
import { must } from "../../../../lib/invariant";
import type { FiscalView } from "../fiscal/snapshot";
import { LOCKUP_COLOURS, LOCKUP_GEOMETRY, LOCKUP_LETTERS_PATH, LOCKUP_RING_PATH, LOCKUP_STUB_PATH, LOCKUP_WORD_RING_PATH } from "./brand-marks";
import { A4, toWinAnsi } from "./plain";

/**
 * The production layout of the fiscal PDFs ("Tax Invoice / Receipt", "Tax Invoice", "Tax Credit Note"), invoice
 * layout 2 (spec `126-invoice-layout-spec.md`).
 *
 * Layout pattern adapted from the 21st.dev "Invoice Line Items Table" by olewandowski1
 * (https://21st.dev/@olewandowski1/components/table-3): a letterhead row (logo left; title, number and date right), a
 * hairline, an open line-items table with right-aligned amounts, a totals block with an emphasised last row and a muted
 * caption. No code from it is used: it is React and Tailwind, this is drawn with pdf-lib calls.
 *
 * Black on white with hairlines, the standard Helvetica faces only, the logo drawn as vector paths
 * (`brand-marks.ts`); no image, no font file, no QR code. The red bands of the view are drawn first on every page, the
 * footer (seller name and TRN, support contact, "Page i of n") last. A long document breaks across pages with a
 * continuation header and the table header repeated; a table row is never split.
 *
 * WinAnsi only: every string of the view is cleaned once (`toWinAnsi`) before layout and the replaced characters are
 * counted once, however often a string is drawn (bands, title and number on every page).
 *
 * Deterministic: no clock and no random id; the dates come from `opts.date`, and the layout depends on the view only,
 * so the same snapshot gives the same bytes.
 */

export const INVOICE_LAYOUT_PRODUCER = "OUTLYY documents (invoice layout 2)";

function hex(h: string): Color {
  return rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
}

const INK_900 = hex("#14101F");
const INK_600 = hex("#574A71");
const INK_300 = hex("#CDC6D8");
const INK_200 = hex("#E6E1EE");
const LAGOON_700 = hex("#036A68");
const SUN_500 = hex(LOCKUP_COLOURS.sun);
const PAPER = hex(LOCKUP_COLOURS.paper);
const DANGER = hex("#B91C1C");

/* Page grid (spec §3). `t` is points down from the top edge of the page; PDF y = PAGE_H − t. */
const PAGE_H = A4.height;
const X0 = 51;
const X1 = A4.width - 51;
const W = X1 - X0;
const TOP = 51;
/** Nothing in the body goes below this (PDF y = 76); the footer zone is under it. */
const FLOOR = PAGE_H - 76;
const XR = X0 + 234.64 + 24;
const XT = X1 - 240;

/** Fixed column widths for the two column sets the view gives (spec §4.4). */
const COLUMN_SETS: { labels: string[]; widths: number[] }[] = [
  { labels: ["Description", "Service date", "Guests", "VAT", "Net", "VAT amt", "Gross"], widths: [175.28, 64, 62, 46, 50, 44, 52] },
  { labels: ["Description", "Service date", "Guests", "VAT", "Discount", "Net", "VAT amt", "Gross"], widths: [135.28, 62, 58, 42, 48, 50, 46, 52] },
];

const QUESTIONS_PREFIX = "Questions: ";

/** The view after one WinAnsi pass. Table cells are split on "\n" before cleaning (cleaning turns it into a space). */
interface CleanView {
  title: string;
  metaTitle: string;
  bands: string[];
  numberLabel: string;
  number: string;
  issueDate: string;
  statusWord: string | null;
  seller: [string, string][];
  booking: [string, string][];
  columns: { label: string; width: number; align: "left" | "right" }[];
  rows: string[][][];
  totals: [string, string][];
  payment: string | null;
  notes: string[];
  questions: string | null;
  footer: string;
}

function cleanView(view: FiscalView): { v: CleanView; replaced: number } {
  let replaced = 0;
  const c = (s: string) => {
    const r = toWinAnsi(s);
    replaced += r.replaced;
    return r.text;
  };
  const pair = ([a, b]: [string, string]): [string, string] => [c(a), c(b)];
  const lastNote = view.notes[view.notes.length - 1];
  const hasQuestions = lastNote !== undefined && lastNote.startsWith(QUESTIONS_PREFIX);
  const body = hasQuestions ? view.notes.slice(0, -1) : view.notes;
  const v: CleanView = {
    title: c(view.title),
    // Metadata is cleaned but not counted, as in the plain layout: it repeats the title and the number.
    metaTitle: toWinAnsi(view.metaTitle).text,
    bands: view.bands.map(c),
    numberLabel: c(view.numberLabel),
    number: c(view.number),
    issueDate: c(view.issueDate),
    statusWord: view.statusWord === null ? null : c(view.statusWord),
    seller: view.seller.map(pair),
    booking: view.booking.map(pair),
    columns: view.columns.map((col) => ({ label: c(col.label), width: col.width, align: col.align === "right" ? "right" : "left" })),
    rows: view.rows.map((cells) => cells.map((cell) => cell.split("\n").map(c))),
    totals: view.totals.map(pair),
    payment: body[0] !== undefined ? c(body[0]) : null,
    notes: body.slice(1).map(c),
    questions: hasQuestions ? c(lastNote) : null,
    footer: c(view.footer),
  };
  return { v, replaced };
}

/**
 * The width of text as `drawText` lays it out. `widthOfTextAtSize` of a standard font adds the font's kerning pairs,
 * but `drawText` writes a plain `Tj` with no kerning, so a measured width would be short of the drawn one and
 * right-aligned text would overrun its edge (review 128 L1). Each character is measured alone: no pair, no kerning.
 */
function measure(font: PDFFont, text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += font.widthOfTextAtSize(ch, size);
  return w;
}

/** Break on spaces; a word longer than the width is cut across lines, never overflowed (as `PlainWriter.wrap`). */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  if (!text) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/ +/)) {
    const next = line ? `${line} ${word}` : word;
    if (measure(font, next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    let w = word;
    while (measure(font, w, size) > width && w.length > 1) {
      let cut = w.length - 1;
      while (cut > 1 && measure(font, w.slice(0, cut), size) > width) cut--;
      lines.push(w.slice(0, cut));
      w = w.slice(cut);
    }
    line = w;
  }
  if (line) lines.push(line);
  return lines;
}

/** A rounded rectangle as an SVG path (y down) from its top-left corner; drawn with `drawSvgPath`. */
function roundedRectPath(w: number, h: number, r: number): string {
  const n = (x: number) => String(Math.round(x * 1000) / 1000);
  return `M${n(r)} 0H${n(w - r)}A${n(r)} ${n(r)} 0 0 1 ${n(w)} ${n(r)}V${n(h - r)}A${n(r)} ${n(r)} 0 0 1 ${n(w - r)} ${n(h)}H${n(r)}A${n(r)} ${n(r)} 0 0 1 0 ${n(h - r)}V${n(r)}A${n(r)} ${n(r)} 0 0 1 ${n(r)} 0Z`;
}

interface TableColumn {
  x: number;
  w: number;
  align: "left" | "right";
  label: string;
}

interface CellLine {
  text: string;
  muted: boolean;
}

interface TableRow {
  cells: CellLine[][];
  /** Size of the right-aligned (numeric) cells: 9, or 8 then 7 when a number does not fit its column. */
  numericSize: number;
  height: number;
}

class InvoiceWriter {
  private page!: PDFPage;
  private t = TOP;

  constructor(
    private readonly doc: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
    private readonly v: CleanView,
  ) {}

  /* ---------------------------------------------------------- primitives */

  private text(s: string, x: number, t: number, size: number, font: PDFFont, color: Color): void {
    if (s) this.page.drawText(s, { x, y: PAGE_H - t, size, font, color });
  }

  private textRight(s: string, right: number, t: number, size: number, font: PDFFont, color: Color): void {
    this.text(s, right - measure(font, s, size), t, size, font, color);
  }

  private rule(t: number, from: number, to: number, thickness: number, color: Color): void {
    this.page.drawLine({ start: { x: from, y: PAGE_H - t }, end: { x: to, y: PAGE_H - t }, thickness, color });
  }

  /* --------------------------------------------------------------- pages */

  /** A new page: the red bands first, then (after page 1) the continuation header. */
  private newPage(continuation: boolean): void {
    this.page = this.doc.addPage([A4.width, A4.height]);
    this.t = TOP;
    this.bands();
    if (continuation) this.continuationHeader();
  }

  private bands(): void {
    for (const b of this.v.bands) {
      const lines = wrap(b, this.bold, 9, W - 12);
      const h = 16 + 11 * (lines.length - 1);
      this.page.drawRectangle({ x: X0, y: PAGE_H - (this.t + h), width: W, height: h, borderColor: DANGER, borderWidth: 1 });
      lines.forEach((line, i) => this.text(line, X0 + 6, this.t + 11 + 11 * i, 9, this.bold, DANGER));
      this.t += h + 4;
    }
    if (this.v.bands.length) this.t += 8;
  }

  private continuationHeader(): void {
    const c = this.t;
    this.text(this.v.title, X0, c + 9, 10, this.bold, INK_900);
    this.text(this.v.number, X0 + measure(this.bold, this.v.title, 10) + 8, c + 9, 10, this.regular, INK_900);
    this.textRight("continued", X1, c + 9, 9, this.regular, INK_600);
    this.rule(c + 17, X0, X1, 0.75, INK_300);
    this.t = c + 29;
  }

  /** Starts a new page when `height` does not fit above the floor. */
  private ensure(height: number): void {
    if (this.t + height > FLOOR) this.newPage(true);
  }

  /* -------------------------------------------------------------- blocks */

  private lockup(x: number, yTop: number, s: number): void {
    const g = LOCKUP_GEOMETRY;
    const p = this.page;
    p.drawSvgPath(LOCKUP_STUB_PATH, { x, y: yTop, scale: s, color: INK_900, borderWidth: 0 });
    p.drawSvgPath(LOCKUP_RING_PATH, { x: x + g.ring.x * s, y: yTop - g.ring.y * s, scale: g.ring.scale * s, color: PAPER, borderWidth: 0 });
    p.drawCircle({ x: x + g.stubSun.cx * s, y: yTop - g.stubSun.cy * s, size: g.stubSun.r * s, color: SUN_500, borderWidth: 0 });
    p.drawLine({
      start: { x: x + g.perforation.x * s, y: yTop - g.perforation.y1 * s },
      end: { x: x + g.perforation.x * s, y: yTop - g.perforation.y2 * s },
      thickness: g.perforation.width * s,
      color: INK_900,
      dashArray: [g.perforation.dash * s, g.perforation.dash * s],
    });
    p.drawSvgPath(LOCKUP_WORD_RING_PATH, { x: x + g.word.x * s, y: yTop - g.word.y * s, scale: g.word.scale * s, color: INK_900, borderWidth: 0 });
    p.drawCircle({ x: x + g.wordSun.cx * s, y: yTop - g.wordSun.cy * s, size: g.wordSun.r * s, color: SUN_500, borderWidth: 0 });
    p.drawSvgPath(LOCKUP_LETTERS_PATH, { x: x + g.word.x * s, y: yTop - g.word.y * s, scale: g.word.scale * s, color: INK_900, borderWidth: 0 });
  }

  /** Page 1 header (spec §4.2): lockup left; title, number, date of issue and status pill right; a hairline. */
  private header(): void {
    const v = this.v;
    const h = this.t;
    this.lockup(X0, PAGE_H - h, 0.5625);
    const titleSize = measure(this.bold, v.title, 20) > 300 ? 16 : 20;
    this.textRight(v.title, X1, h + 16, titleSize, this.bold, INK_900);
    this.textRight(v.numberLabel, X1 - measure(this.bold, v.number, 11) - 6, h + 34, 9, this.regular, INK_600);
    this.textRight(v.number, X1, h + 34, 11, this.bold, INK_900);
    this.textRight("Date of issue", X1 - measure(this.regular, v.issueDate, 10) - 6, h + 48, 9, this.regular, INK_600);
    this.textRight(v.issueDate, X1, h + 48, 10, this.regular, INK_900);
    if (v.statusWord) {
      // The word carries the meaning; the colour only repeats it.
      const colour = v.statusWord === "PAID" ? LAGOON_700 : INK_900;
      const tw = measure(this.bold, v.statusWord, 9);
      const left = X1 - (tw + 16);
      this.page.drawSvgPath(roundedRectPath(tw + 16, 16, 8), { x: left, y: PAGE_H - (h + 58), borderColor: colour, borderWidth: 1 });
      this.text(v.statusWord, left + 8, h + 69, 9, this.bold, colour);
    }
    this.rule(h + 86, X0, X1, 0.75, INK_300);
    this.t = h + 102;
  }

  /** "Label  value" rows of one column of the Seller and Booking block. Answers the bottom of the column. */
  private pairs(rows: [string, string][], x: number, labelCol: number, valueCol: number, top: number): number {
    let rt = top;
    rows.forEach(([label, value], i) => {
      const valueFont = i === 0 ? this.bold : this.regular;
      const labelLines = wrap(label, this.regular, 9, labelCol - 4);
      const valueLines = wrap(value, valueFont, 10, valueCol);
      labelLines.forEach((l, j) => this.text(l, x, rt + 10 + 14 * j, 9, this.regular, INK_600));
      valueLines.forEach((l, j) => this.text(l, x + labelCol, rt + 10 + 14 * j, 10, valueFont, INK_900));
      rt += 14 * Math.max(labelLines.length, valueLines.length) + 3;
    });
    return rt;
  }

  /** Seller left, Booking right (spec §4.3); the left column is drawn whole first. */
  private parties(): void {
    const p = this.t;
    this.text("SELLER", X0, p + 8, 8, this.bold, INK_600);
    const left = this.pairs(this.v.seller, X0, 62, 172.64, p + 18);
    this.text("BOOKING", XR, p + 8, 8, this.bold, INK_600);
    const right = this.pairs(this.v.booking, XR, 84, 150.64, p + 18);
    this.t = Math.max(left, right) + 20;
  }

  private tableColumns(): TableColumn[] {
    const labels = this.v.columns.map((c) => c.label);
    const set = COLUMN_SETS.find((s) => s.labels.length === labels.length && s.labels.every((l, i) => l === labels[i]));
    let x = X0;
    return this.v.columns.map((c, i) => {
      // A matched set has one width per label, so one per column.
      const w = set ? must(set.widths[i], `invoice: no width for column ${i}`) : c.width * W;
      const col = { x, w, align: c.align as "left" | "right", label: c.label };
      x += w;
      return col;
    });
  }

  private cellFont(i: number, cols: TableColumn[]): PDFFont {
    return i === cols.length - 1 ? this.bold : this.regular;
  }

  private tableRow(cells: string[][], cols: TableColumn[]): TableRow {
    // A number is never wrapped or cut: the numeric cells of the row shrink to 8, then 7, when one does not fit.
    const fits = (size: number) => cols.every((c, i) => c.align !== "right" || (cells[i] ?? []).every((p) => measure(this.cellFont(i, cols), p, size) <= c.w - 4));
    const numericSize = fits(9) ? 9 : fits(8) ? 8 : 7;
    const lines: CellLine[][] = cols.map((c, i) => {
      const parts = cells[i] ?? [""];
      if (c.align === "right") return parts.map((text) => ({ text, muted: false }));
      // Lines after a "\n" (a credit note's "Full refund" / "Partial refund") are muted.
      return parts.flatMap((part, k) => wrap(part, this.cellFont(i, cols), 9, c.w - 8).map((text) => ({ text, muted: k > 0 })));
    });
    const n = Math.max(1, ...lines.map((l) => l.length));
    return { cells: lines, numericSize, height: 12 * n + 12 };
  }

  private tableHeader(cols: TableColumn[]): void {
    const top = this.t;
    this.rule(top, X0, X1, 0.75, INK_900);
    for (const c of cols) {
      if (c.align === "right") this.textRight(c.label, c.x + c.w, top + 14, 8, this.bold, INK_600);
      else this.text(c.label, c.x, top + 14, 8, this.bold, INK_600);
    }
    this.rule(top + 22, X0, X1, 0.75, INK_300);
    this.t = top + 22;
  }

  private drawRow(row: TableRow, cols: TableColumn[]): void {
    const top = this.t;
    cols.forEach((c, i) => {
      const font = this.cellFont(i, cols);
      must(row.cells[i], `invoice: row has no cell for column ${i}`).forEach((line, j) => {
        const t = top + 14 + 12 * j;
        const color = line.muted ? INK_600 : INK_900;
        if (c.align === "right") this.textRight(line.text, c.x + c.w, t, row.numericSize, font, color);
        else this.text(line.text, c.x, t, 9, font, color);
      });
    });
    this.t = top + row.height;
  }

  /** The lines table (spec §4.4): header repeated after a page break, a row never split. */
  private table(): void {
    const cols = this.tableColumns();
    const rows = this.v.rows.map((cells) => this.tableRow(cells, cols));
    // The header never stands alone at the foot of a page.
    this.ensure(22 + (rows[0]?.height ?? 0));
    this.tableHeader(cols);
    rows.forEach((row, i) => {
      if (i > 0) {
        if (this.t + row.height > FLOOR) {
          this.rule(this.t, X0, X1, 0.75, INK_300);
          this.newPage(true);
          this.tableHeader(cols);
        } else this.rule(this.t, X0, X1, 0.5, INK_200);
      }
      this.drawRow(row, cols);
    });
    this.rule(this.t, X0, X1, 0.75, INK_300);
  }

  /** Totals (spec §4.5) and the payment line (§4.6), kept together on one page. */
  private totalsAndPayment(): void {
    const v = this.v;
    const exact = v.totals.findIndex(([label]) => label === "Total" || label === "Total credited");
    const emph = exact >= 0 ? exact : v.totals.length - 1;
    const plan = v.totals.map(([label, value], i) => {
      const strong = i === emph;
      const font = strong ? this.bold : this.regular;
      const size = strong ? 12 : 10;
      const lines = wrap(label, font, size, 140);
      return { lines, value, strong, font, size };
    });
    const payment = v.payment ? wrap(v.payment, this.bold, 9, 240) : [];
    let height = 12;
    plan.forEach((r, i) => {
      if (r.strong) height += 4 + 24 + 12 * (r.lines.length - 1);
      else height += (i === emph + 1 ? 2 : 0) + 16 + 12 * (r.lines.length - 1);
    });
    if (payment.length) height += 10 + 12 * payment.length;
    this.ensure(height);

    let t = this.t + 12;
    plan.forEach((r, i) => {
      if (r.strong) {
        t += 4;
        this.rule(t, XT, X1, 0.75, INK_900);
        r.lines.forEach((l, j) => this.text(l, XT, t + 17 + 12 * j, r.size, r.font, INK_900));
        this.textRight(r.value, X1, t + 17, r.size, r.font, INK_900);
        t += 24 + 12 * (r.lines.length - 1);
        return;
      }
      if (i === emph + 1) t += 2;
      r.lines.forEach((l, j) => this.text(l, XT, t + 11 + 12 * j, r.size, r.font, INK_600));
      this.textRight(r.value, X1, t + 11, r.size, r.font, INK_900);
      t += 16 + 12 * (r.lines.length - 1);
    });
    if (payment.length) {
      t += 10;
      payment.forEach((l, j) => this.textRight(l, X1, t + 9 + 12 * j, 9, this.bold, INK_900));
      t += 12 * payment.length;
    }
    this.t = t;
  }

  /** The remaining notes (spec §4.7) under a hairline, muted, line by line across pages. */
  private notes(): void {
    const lines = this.v.notes.flatMap((n) => wrap(n, this.regular, 9, W));
    if (!lines.length) return;
    this.t += 18;
    this.ensure(12 + 13);
    this.rule(this.t, X0, X1, 0.5, INK_200);
    this.t += 12;
    for (const line of lines) {
      this.ensure(13);
      this.text(line, X0, this.t + 9, 9, this.regular, INK_600);
      this.t += 13;
    }
  }

  /** Footer on every page, drawn last once the page count is known (spec §4.8). PDF y from the bottom edge. */
  private footers(): void {
    const pages = this.doc.getPages();
    const footer = wrap(this.v.footer, this.regular, 8, 400);
    const questions = this.v.questions ? wrap(this.v.questions, this.regular, 8, W) : [];
    pages.forEach((page, i) => {
      page.drawLine({ start: { x: X0, y: 66 }, end: { x: X1, y: 66 }, thickness: 0.5, color: INK_200 });
      let y = 54;
      footer.forEach((l, j) => {
        page.drawText(l, { x: X0, y: 54 - 11 * j, size: 8, font: this.regular, color: INK_600 });
        y = 54 - 11 * (j + 1);
      });
      const label = `Page ${i + 1} of ${pages.length}`;
      page.drawText(label, { x: X1 - measure(this.regular, label, 8), y: 54, size: 8, font: this.regular, color: INK_600 });
      for (const l of questions) {
        page.drawText(l, { x: X0, y, size: 8, font: this.regular, color: INK_600 });
        y -= 11;
      }
    });
  }

  draw(): void {
    this.newPage(false);
    this.header();
    this.parties();
    this.table();
    this.totalsAndPayment();
    this.notes();
    this.footers();
  }
}

export async function renderInvoiceLayout(view: FiscalView, opts: { date: Date }): Promise<{ bytes: Uint8Array; replacedChars: number }> {
  const { v, replaced } = cleanView(view);
  const doc = await PDFDocument.create({ updateMetadata: false });
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(v.metaTitle, { showInWindowTitleBar: true });
  doc.setLanguage("en");
  doc.setProducer(INVOICE_LAYOUT_PRODUCER);
  doc.setCreator("OUTLYY");
  doc.setSubject(v.title);
  doc.setKeywords(["OUTLYY", v.number]);
  doc.setCreationDate(opts.date);
  doc.setModificationDate(opts.date);
  new InvoiceWriter(doc, regular, bold, v).draw();
  // No object streams: every dictionary stays visible to the strict validator (src/server/documents/pdf.ts).
  const bytes = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  return { bytes, replacedChars: replaced };
}
