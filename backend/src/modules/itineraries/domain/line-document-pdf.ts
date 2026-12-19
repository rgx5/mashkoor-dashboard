import { convertInstalments, formatMoney, isForeignQuote, lineTotal, quoteFactor, quoteFinalAmount, round2, type QuoteCurrencyFields, type CompanyProfile, type GstSummary, type FlightSegment, type HotelStay, type ItineraryDay, type ItineraryLine } from "@mashkoor/shared";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export const M = 36;

/**
 * Looks for the Noto Sans files in assets/fonts (OFL-licensed, with the rupee sign). Text is set in Medium, which prints much more
 * solidly than Regular, and emphasis in Bold. Without the files the PDF falls back to Helvetica and prints "Rs.".
 */
export function findFonts() {
  for (const dir of [join(process.cwd(), "assets", "fonts"), join(__dirname, "..", "..", "..", "..", "assets", "fonts")]) {
    const regular = join(dir, "NotoSans-Regular.ttf");
    const medium = join(dir, "NotoSans-Medium.ttf");
    const bold = join(dir, "NotoSans-Bold.ttf");
    if (existsSync(regular) && existsSync(bold)) return { regular: existsSync(medium) ? medium : regular, bold };
  }
  return null;
}

/** The profile's uploaded logo wins; otherwise the logo bundled in assets/. */
export function findLogo(dataUrl: string | null): Buffer | null {
  if (dataUrl) return Buffer.from(dataUrl.split(",")[1] ?? "", "base64");
  for (const dir of [join(process.cwd(), "assets"), join(__dirname, "..", "..", "..", "..", "assets")]) {
    const file = join(dir, "logo.jpg");
    if (existsSync(file)) return readFileSync(file);
  }
  return null;
}

const dateOnly = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
export const formatPdfDate = (v: string | null | undefined) => (v ? dateOnly.format(new Date(v)) : "");

/** Everything a quotation or an invoice prints, in one shape, so both come out in the same layout. */
export interface LineDocument {
  kind: "QUOTATION" | "INVOICE";
  /** Printed in the corner instead of the kind, e.g. "TAX INVOICE". */
  heading?: string;
  refNo: string;
  /** The line under the number: when it was made, and until when it is valid or due. */
  headerNote: string;
  /** "Prepared for" on a quotation, "Billed to" on an invoice. */
  customerLabel: string;
  customer: { name: string; phone?: string | null; email?: string | null; /** Lines under the name, above the phone and email: GSTIN, billing address. */ details?: string[] };
  /** Label and value pairs shown three to a row under the parties (tour, dates, travellers, status…). */
  facts: [string, string][];
  subject?: string | null;
  description?: string | null;
  lines: ItineraryLine[];
  adjustment: number;
  total: number;
  /** Set to print every amount in another currency. The figures above stay in rupees; only the print is converted. */
  quote?: QuoteCurrencyFields;
  /** Rows added under the total on an invoice: what is paid, what is left. */
  afterTotal?: { label: string; value: number; big?: boolean }[];
  /** On a GST invoice: the tax rows (CGST and SGST, or IGST) that replace the single sub total, and the tax summary by rate. */
  gst?: GstSummary;
  /** Leave out the bank and UPI block: a credit note asks for no payment. */
  hidePaymentDetails?: boolean;
  /** The total in words, boxed under the totals. */
  totalInWords?: string;
  /** Label of the single price when printed without a breakup. */
  packageLabel: string;
  schedule?: { label: string; date: string; amount: number }[];
  /** Payments already received, on an invoice. A refund is shown as money going back. */
  payments?: { date: string; details: string; amount: number; refund?: boolean }[];
  flights?: FlightSegment[];
  /** Screenshots of flight details (PNG or JPEG), printed under the flights table. */
  flightImages?: Buffer[];
  /** Destination or package photos of the trip as a whole. */
  tripImages?: Buffer[];
  hotels?: HotelStay[];
  /** Heading of the hotel distance column: "From Haram" for Makkah and Madinah stays, otherwise just "Distance". */
  hotelDistanceLabel?: string;
  days?: ItineraryDay[];
  inclusions?: string[];
  exclusions?: string[];
  notes?: string | null;
  terms?: string | null;
  footer: string;
}

/**
 * The shared PDF layout for quotations and invoices: black and grey only, two type sizes, and a full border round every
 * table. `breakup` true prints every item with its own price, discount, tax and total; false prints the same items with
 * their quantities but no prices, and one price at the bottom.
 */
/** Width and height of a PNG or JPEG, read from its header. Throws for anything else, which the caller treats as "leave it out". */
export function imageSize(buf: Buffer): { width: number; height: number } {
  if (buf.length > 24 && buf.subarray(1, 4).toString("latin1") === "PNG") return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) throw new Error("bad JPEG");
      const marker = buf[i + 1]!;
      // Start-of-frame markers (not DHT/JPG/DAC) carry the size.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  throw new Error("unsupported image");
}

export async function renderLineDocument(profile: CompanyProfile, d: LineDocument, breakup: boolean, title: string): Promise<Buffer> {
  const fonts = findFonts();
  const doc = new PDFDocument({ size: "A4", margin: M, bufferPages: true, info: { Title: title, Author: profile.name } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  // Two type sizes and two colours, everywhere: SIZE for everything, BIG for the number, the customer and the total. Both colours are
  // dark enough to survive a laser or inkjet printer, and the body text is a medium-weight font so nothing prints thin.
  const SIZE = 9.5;
  const BIG = 14;
  const BLACK = "#000000";
  const GREY = "#333333";
  // Table borders and rules print lighter than body text, so the page doesn't read as a grid of heavy black lines.
  const LINE_COLOR = "#999999";
  // The app's plum accent, used only on table header rows so they read as a group at a glance.
  const ACCENT = "#7a1a5e";
  const ACCENT_BG = "#f3e1ec";
  const RULE = 0.9;
  const PAD = 6;

  const W = doc.page.width - M * 2;
  const BOTTOM = doc.page.height - 60;
  const font = (bold = false) => doc.font(fonts ? (bold ? fonts.bold : fonts.regular) : bold ? "Helvetica-Bold" : "Helvetica");
  const sym = fonts ? "₹" : "Rs.";
  const foreign = d.quote && isForeignQuote(d.quote) ? d.quote : null;
  const factor = foreign ? quoteFactor(d.total, foreign) : 1;
  const printed = (n: number) => (foreign ? formatMoney(n, foreign.quoteCurrency) : `${sym} ${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`);
  /** A rupee figure, printed in the document's currency. */
  const money = (n: number) => printed(foreign ? round2(n * factor) : n);
  /** The same, inside the item table: a bare number in another currency, as the heading names it. */
  const itemMoney = (n: number) => (foreign ? round2(n * factor).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : money(n));
  const moneyExact = (n: number) => `${sym} ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const ensure = (h: number) => {
    if (doc.y + h > BOTTOM) doc.addPage();
  };

  const write = (s: string, x: number, y: number, o: { w: number; bold?: boolean; size?: number; color?: string; align?: "left" | "right" | "center"; spacing?: number; oneLine?: boolean }) => {
    font(o.bold).fontSize(o.size ?? SIZE).fillColor(o.color ?? BLACK).text(s, x, y, { width: o.w, align: o.align ?? "left", characterSpacing: o.spacing, lineBreak: !o.oneLine });
  };
  const heightOf = (s: string, w: number, bold = false, size = SIZE) => {
    font(bold).fontSize(size);
    return doc.heightOfString(s || " ", { width: w });
  };
  const rect = (x: number, y: number, w: number, h: number) => doc.rect(x, y, w, h).lineWidth(RULE).strokeColor(LINE_COLOR).stroke();
  const vlines = (xs: number[], y: number, h: number) => {
    for (const x of xs) doc.moveTo(x, y).lineTo(x, y + h).lineWidth(RULE).strokeColor(LINE_COLOR).stroke();
  };
  /** A table's header row: tinted and bordered, so it reads as one group against the plain body rows below it. */
  const headRow = (x: number, y: number, w: number, h: number) => {
    doc.rect(x, y, w, h).fill(ACCENT_BG);
    rect(x, y, w, h);
  };
  const section = (heading: string) => {
    // Keep a heading together with its first rows instead of stranding it at the foot of a page.
    ensure(100);
    doc.y += 16;
    const y0 = doc.y;
    const label = heading.toUpperCase();
    write(label, M, y0, { w: W, bold: true, spacing: 1, oneLine: true });
    // pdfkit moves doc.y past the text on its own; set it explicitly so the table sits a fixed, small distance under the heading.
    doc.y = y0 + heightOf(label, W, true) + 6;
  };

  /** A table with a border round every cell: a bold header row, then one row per entry. Rows wrap and never split across pages. */
  const table = (columns: { label: string; width: number; align?: "left" | "right" }[], rows: string[][]) => {
    const xs: number[] = [];
    let acc = M;
    for (const c of columns) {
      xs.push(acc);
      acc += c.width;
    }
    const head = () => {
      const h = Math.max(...columns.map((c) => heightOf(c.label, c.width - PAD * 2, true))) + PAD * 2;
      const y0 = doc.y;
      headRow(M, y0, W, h);
      vlines(xs.slice(1), y0, h);
      columns.forEach((c, i) => write(c.label, xs[i]! + PAD, y0 + PAD, { w: c.width - PAD * 2, bold: true, align: c.align, color: ACCENT }));
      doc.y = y0 + h;
    };
    const rowHeight = (r: string[]) => Math.max(...r.map((c, i) => heightOf(c, columns[i]!.width - PAD * 2))) + PAD * 2;
    const headHeight = Math.max(...columns.map((c) => heightOf(c.label, c.width - PAD * 2, true))) + PAD * 2;
    if (doc.y + headHeight + (rows[0] ? rowHeight(rows[0]) : 0) > BOTTOM) doc.addPage();
    head();
    for (const r of rows) {
      const h = rowHeight(r);
      if (doc.y + h > BOTTOM) {
        doc.addPage();
        head();
      }
      const y0 = doc.y;
      rect(M, y0, W, h);
      vlines(xs.slice(1), y0, h);
      r.forEach((c, i) => write(c, xs[i]! + PAD, y0 + PAD, { w: columns[i]!.width - PAD * 2, align: columns[i]!.align }));
      doc.y = y0 + h;
    }
  };

  /** A single-column list whose bold first row is its own title (inclusions, notes, documents). */
  const listTable = (heading: string, items: string[]) => {
    ensure(80);
    doc.y += 16;
    table([{ label: heading, width: W }], items.map((item) => [item]));
  };

  // ── Header: who we are, and what this document is ─────────────────────
  const logo = findLogo(profile.logoDataUrl);
  if (logo) {
    try {
      doc.image(logo, M, 24, { fit: [180, 76] });
    } catch {
      /* an unreadable logo just leaves the header without one */
    }
  } else {
    write(profile.legalName ?? profile.name, M, 40, { w: W * 0.5, bold: true, size: BIG, oneLine: true });
  }
  // Mashkoor’s own layout has no document-type label on quotations; a document that sets `heading` (TAX INVOICE, CREDIT NOTE) still gets one.
  if (d.heading) write(d.heading, M + W * 0.5, 30, { w: W * 0.5, align: "right", color: GREY, spacing: 3, oneLine: true });
  write(d.refNo, M + W * 0.5, 46, { w: W * 0.5, align: "right", bold: true, size: BIG, oneLine: true });
  write(d.headerNote, M + W * 0.5, 68, { w: W * 0.5, align: "right", color: GREY, oneLine: true });
  doc.y = 110;

  // ── Customer / from ───────────────────────────────────────────────────
  const half = W / 2;
  const contact = [profile.phones.join("  ·  "), profile.email, profile.gstin && `GST ${profile.gstin}`, profile.pan && `PAN ${profile.pan}`].filter(Boolean) as string[];
  const fromText = [profile.address ?? "", ...contact].filter(Boolean).join("\n");
  const customerContact = [...(d.customer.details ?? []), [d.customer.phone, d.customer.email].filter(Boolean).join("  ·  ")].filter(Boolean).join("\n");
  const leftH = 18 + heightOf(d.customer.name, half - PAD * 2, true, BIG) + (customerContact ? heightOf(customerContact, half - PAD * 2) + 2 : 0);
  const rightH = 18 + heightOf(profile.legalName ?? profile.name, half - PAD * 2, true) + heightOf(fromText, half - PAD * 2);
  const partiesH = Math.max(leftH, rightH) + PAD * 2;
  const py = doc.y;
  rect(M, py, W, partiesH);
  vlines([M + half], py, partiesH);
  write(d.customerLabel, M + PAD, py + PAD, { w: half - PAD * 2, color: GREY, oneLine: true });
  write(d.customer.name, M + PAD, py + PAD + 16, { w: half - PAD * 2, bold: true, size: BIG });
  if (customerContact) write(customerContact, M + PAD, py + PAD + 16 + heightOf(d.customer.name, half - PAD * 2, true, BIG) + 2, { w: half - PAD * 2, color: GREY });
  write("From", M + half + PAD, py + PAD, { w: half - PAD * 2, color: GREY, oneLine: true });
  write(profile.legalName ?? profile.name, M + half + PAD, py + PAD + 16, { w: half - PAD * 2, bold: true });
  write(fromText, M + half + PAD, py + PAD + 16 + heightOf(profile.legalName ?? profile.name, half - PAD * 2, true) + 2, { w: half - PAD * 2, color: GREY });
  doc.y = py + partiesH;

  // ── The details in a few lines ────────────────────────────────────────
  const facts = d.facts.filter(([, v]) => v);
  const cw = W / 3;
  for (let i = 0; i < facts.length; i += 3) {
    const row = facts.slice(i, i + 3);
    const h = Math.max(...row.map(([, v]) => heightOf(v, cw - PAD * 2, true))) + 16 + PAD * 2;
    ensure(h);
    const y0 = doc.y;
    rect(M, y0, W, h);
    vlines([M + cw, M + cw * 2].filter((_, j) => j < row.length - 1 || row.length === 3), y0, h);
    row.forEach(([k, v], j) => {
      write(k, M + j * cw + PAD, y0 + PAD, { w: cw - PAD * 2, color: GREY, oneLine: true });
      write(v, M + j * cw + PAD, y0 + PAD + 16, { w: cw - PAD * 2, bold: true });
    });
    doc.y = y0 + h;
  }

  if (d.subject || d.description) {
    const parts = [d.subject ? { text: d.subject, bold: true, color: BLACK } : null, d.description ? { text: d.description, bold: false, color: GREY } : null].filter(Boolean) as { text: string; bold: boolean; color: string }[];
    const h = parts.reduce((n, p) => n + heightOf(p.text, W - PAD * 2, p.bold) + 4, 0) + PAD * 2 + (d.subject ? 16 : 0);
    ensure(h);
    const y0 = doc.y;
    rect(M, y0, W, h);
    let cy = y0 + PAD;
    if (d.subject) {
      write("Subject", M + PAD, cy, { w: W - PAD * 2, color: GREY, oneLine: true });
      cy += 16;
    }
    for (const p of parts) {
      write(p.text, M + PAD, cy, { w: W - PAD * 2, bold: p.bold, color: p.color });
      cy += heightOf(p.text, W - PAD * 2, p.bold) + 4;
    }
    doc.y = y0 + h;
  }

  // ── Pricing ───────────────────────────────────────────────────────────
  // In another currency the item columns are too narrow to repeat the code, so the heading carries it once.
  section(`${d.kind === "INVOICE" ? "Items" : "Pricing"}${foreign ? ` (${foreign.quoteCurrency})` : ""}`);
  const wNo = 26;
  const wQty = breakup ? 32 : 60;
  const wPrice = breakup ? 70 : 0;
  const wLess = breakup ? 60 : 0;
  const wTax = breakup ? 62 : 0;
  const wTotal = breakup ? 80 : 0;
  const wName = W - wNo - wQty - wPrice - wLess - wTax - wTotal;
  const pc = [
    { label: "No", w: wNo, align: "left" as const },
    { label: "Item", w: wName, align: "left" as const },
    { label: "Qty", w: wQty, align: "right" as const },
    ...(breakup ? [{ label: "Price", w: wPrice, align: "right" as const }, { label: "Less", w: wLess, align: "right" as const }, { label: "Tax", w: wTax, align: "right" as const }, { label: "Total", w: wTotal, align: "right" as const }] : []),
  ];
  const pxs: number[] = [];
  let pacc = M;
  for (const c of pc) {
    pxs.push(pacc);
    pacc += c.w;
  }
  const pricingHead = () => {
    const y0 = doc.y;
    const h = SIZE + PAD * 2 + 2;
    headRow(M, y0, W, h);
    vlines(pxs.slice(1), y0, h);
    pc.forEach((c, i) => write(c.label, pxs[i]! + PAD, y0 + PAD, { w: c.w - PAD * 2, bold: true, align: c.align, oneLine: true, color: ACCENT }));
    doc.y = y0 + h;
  };
  pricingHead();
  d.lines.forEach((l, i) => {
    const detail = [l.detail, l.sac ? `SAC ${l.sac}` : null].filter(Boolean).join("\n");
    // What the supplier actually billed, for a foreign-currency line — informational only; unitPrice (INR) is the figure everything uses.
    const fxNote = !foreign && breakup && l.currency && l.currency !== "INR" && l.foreignAmount != null && l.fxRate ? `${l.currency} ${l.foreignAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} @ ${moneyExact(l.fxRate)}/${l.currency}` : "";
    const inner = wName - PAD * 2;
    const th = heightOf(l.description, inner, true);
    const dh = detail ? heightOf(detail, inner) + 2 : 0;
    const fh = fxNote ? heightOf(fxNote, inner) + 2 : 0;
    const taxLabel = (l.taxPercent ?? 0) > 0 ? 14 : 0;
    const h = Math.max(th + dh + fh + PAD * 2, SIZE + PAD * 2 + taxLabel + 2);
    // The last item travels with the totals, so a page never starts with a total and no items above it.
    if (doc.y + h + (i === d.lines.length - 1 ? 110 : 0) > BOTTOM) {
      doc.addPage();
      pricingHead();
    }
    const y0 = doc.y;
    rect(M, y0, W, h);
    vlines(pxs.slice(1), y0, h);
    const amount = l.quantity * l.unitPrice;
    const tax = Math.round((Math.max(0, amount - (l.discount ?? 0)) * (l.taxPercent ?? 0)) / 100);
    write(String(i + 1), pxs[0]! + PAD, y0 + PAD, { w: wNo - PAD * 2, color: GREY, oneLine: true });
    write(l.description, pxs[1]! + PAD, y0 + PAD, { w: inner, bold: true });
    if (detail) write(detail, pxs[1]! + PAD, y0 + PAD + th + 2, { w: inner, color: GREY });
    if (fxNote) write(fxNote, pxs[1]! + PAD, y0 + PAD + th + dh + 2, { w: inner, color: GREY });
    write(String(l.quantity), pxs[2]! + PAD, y0 + PAD, { w: wQty - PAD * 2, align: "right", oneLine: true });
    if (breakup) {
      write(itemMoney(l.unitPrice), pxs[3]! + PAD, y0 + PAD, { w: wPrice - PAD * 2, align: "right", oneLine: true });
      write(l.discount ? itemMoney(l.discount) : "—", pxs[4]! + PAD, y0 + PAD, { w: wLess - PAD * 2, align: "right", color: l.discount ? BLACK : GREY, oneLine: true });
      write(tax ? itemMoney(tax) : "—", pxs[5]! + PAD, y0 + PAD, { w: wTax - PAD * 2, align: "right", color: tax ? BLACK : GREY, oneLine: true });
      if ((l.taxPercent ?? 0) > 0) write(`${l.taxPercent}%`, pxs[5]! + PAD, y0 + PAD + 14, { w: wTax - PAD * 2, align: "right", color: GREY, oneLine: true });
      write(itemMoney(lineTotal(l)), pxs[6]! + PAD, y0 + PAD, { w: wTotal - PAD * 2, align: "right", bold: true, oneLine: true });
    }
    doc.y = y0 + h;
  });
  if (d.lines.length === 0) {
    const y0 = doc.y;
    rect(M, y0, W, 30);
    write("No items priced yet.", M + PAD, y0 + PAD + 2, { w: W - PAD * 2, color: GREY, oneLine: true });
    doc.y = y0 + 30;
  }

  // ── Totals ────────────────────────────────────────────────────────────
  ensure(110);
  doc.y += 12;
  const subTotal = d.lines.reduce((n, l) => n + lineTotal(l), 0);
  // In another currency the sub total is the sum of the printed lines, and any rounding shows in the adjustment, so the page adds up.
  const shownSub = foreign ? round2(d.lines.reduce((n, l) => n + round2(lineTotal(l) * factor), 0)) : subTotal;
  const shownTotal = foreign ? quoteFinalAmount(d.total, foreign) : d.total;
  const shownAdjustment = foreign ? round2(shownTotal - shownSub) : d.adjustment;
  const tw = 270;
  const tx = M + W - tw;
  const labelW = 120;
  /** Taxable value, then the tax the way the law wants it shown: CGST and SGST within a state, IGST between states, or one tax line for a seller with no GSTIN. */
  const taxRows = (g: GstSummary) => [
    { label: "Taxable value", value: money(g.taxable) },
    ...(g.mode === "INTRA" ? [{ label: "CGST", value: money(g.cgst) }, { label: "SGST", value: money(g.sgst) }] : g.mode === "INTER" ? [{ label: "IGST", value: money(g.igst) }] : [{ label: "Tax", value: money(g.tax) }]),
  ];
  const totalRows: { label: string; value: string; big?: boolean }[] = [
    ...(breakup
      ? [...(d.gst ? taxRows(d.gst) : [{ label: "Sub total", value: printed(shownSub) }]), ...(shownAdjustment ? [{ label: d.adjustment ? "Adjustment" : "Rounding", value: printed(shownAdjustment) }] : []), { label: "Total", value: printed(shownTotal), big: true }]
      : [{ label: d.packageLabel, value: printed(shownTotal), big: true }]),
    ...(d.afterTotal ?? []).map((r) => ({ label: r.label, value: money(r.value), big: r.big })),
  ];
  for (const r of totalRows) {
    const h = r.big ? BIG + PAD * 2 + 2 : SIZE + PAD * 2 + 2;
    const y0 = doc.y;
    rect(tx, y0, tw, h);
    vlines([tx + labelW], y0, h);
    write(r.label, tx + PAD, y0 + PAD + (r.big ? 2 : 0), { w: labelW - PAD * 2, bold: r.big, oneLine: true });
    write(r.value, tx + labelW + PAD, y0 + PAD, { w: tw - labelW - PAD * 2, align: "right", bold: r.big, size: r.big ? BIG : SIZE, oneLine: true });
    doc.y = y0 + h;
  }
  doc.y += 4;

  if (d.totalInWords) {
    const h = heightOf(d.totalInWords, W - PAD * 2, true) + PAD * 2;
    ensure(h + 8);
    doc.y += 6;
    const y0 = doc.y;
    rect(M, y0, W, h);
    write(d.totalInWords, M + PAD, y0 + PAD, { w: W - PAD * 2, bold: true });
    doc.y = y0 + h;
  }
  if (d.gst && breakup && d.gst.mode !== "NONE" && d.gst.tax > 0) {
    const g = d.gst;
    // Keep this small table on one page: start a new page rather than split it.
    ensure(60 + (g.byRate.length + 2) * 26);
    section("Tax summary");
    const split = g.mode === "INTRA";
    const cols = [{ label: "Rate", width: W * 0.12 }, { label: "Taxable value", width: W * 0.22, align: "right" as const }, ...(split ? [{ label: "CGST", width: W * 0.22, align: "right" as const }, { label: "SGST", width: W * 0.22, align: "right" as const }] : [{ label: "IGST", width: W * 0.44, align: "right" as const }]), { label: "Total tax", width: W * 0.22, align: "right" as const }];
    const body = g.byRate.map((r) => [`${r.rate}%`, money(r.taxable), ...(split ? [money(r.cgst), money(r.sgst)] : [money(r.igst)]), money(r.tax)]);
    body.push(["Total", money(g.taxable), ...(split ? [money(g.cgst), money(g.sgst)] : [money(g.igst)]), money(g.tax)]);
    table(cols, body);
  }

  // ── Payments received (invoice) and the payment schedule ──────────────
  if (d.payments?.length) {
    section("Payments received");
    table([{ label: "Date", width: W * 0.18 }, { label: "Receipt and method", width: W * 0.57 }, { label: "Amount", width: W * 0.25, align: "right" }], d.payments.map((p) => [p.date, p.details, `${p.refund ? "−" : ""}${money(p.amount)}`]));
  }
  if (d.schedule?.length) {
    section("Payment schedule");
    table([{ label: "Payment", width: W * 0.45 }, { label: "Due date", width: W * 0.3 }, { label: "Amount", width: W * 0.25, align: "right" }], (foreign ? convertInstalments(d.schedule, d.total, foreign) : d.schedule).map((p) => [p.label, p.date, printed(p.amount)]));
  }

  /** Each photo in a bordered box as wide as the page allows, never split across pages. */
  const photos = (images: Buffer[]) => {
    for (const image of images) {
      try {
        const { width, height } = imageSize(image);
        const scale = Math.min((W - PAD * 2) / width, 340 / height, 1.5);
        const w = width * scale;
        const h = height * scale;
        doc.y += 8;
        ensure(h + PAD * 2);
        const y0 = doc.y;
        rect(M, y0, W, h + PAD * 2);
        doc.image(image, M + (W - w) / 2, y0 + PAD, { width: w, height: h });
        doc.y = y0 + h + PAD * 2;
      } catch {
        /* an image the PDF can't read is left out rather than failing the whole quotation */
      }
    }
  };
  if (d.tripImages?.length) {
    // The heading moves to the next page with its first photo rather than being left behind.
    try {
      const { width, height } = imageSize(d.tripImages[0]!);
      ensure(height * Math.min((W - PAD * 2) / width, 340 / height, 1.5) + PAD * 2 + 48);
    } catch {
      /* unreadable: photos() leaves it out */
    }
    section("Photos");
    photos(d.tripImages);
  }

  // ── Flights and hotels, when they were filled in ──────────────────────
  if (d.flights?.length || d.flightImages?.length) {
    section("Flights");
    if (d.flights?.length) {
      // Fixed widths for the short columns; baggage takes what is left, so a long Zamzam allowance wraps instead of squeezing the rest.
      const fw = [46, 62, 62, 62, 62, 72, 62];
      table(
        [
          { label: "Trip", width: fw[0]! },
          { label: "From", width: fw[1]! },
          { label: "Departs", width: fw[2]! },
          { label: "To", width: fw[3]! },
          { label: "Arrives", width: fw[4]! },
          { label: "Flight", width: fw[5]! },
          { label: "Stops", width: fw[6]! },
          { label: "Baggage", width: W - fw.reduce((a, b) => a + b, 0) },
        ],
        d.flights.map((f) => [
          f.tripType,
          f.departureCity,
          f.departureAt,
          f.arrivalCity,
          f.arrivalAt,
          [f.airline, f.flightNumber].filter(Boolean).join("\n"),
          [f.stops, f.layover && `Layover ${f.layover}`].filter(Boolean).join("\n"),
          [f.handCarry && `Hand ${f.handCarry}`, f.checkInBaggage && `Check-in ${f.checkInBaggage}`, f.zamzam && `Zamzam ${f.zamzam}`].filter(Boolean).join("\n"),
        ]),
      );
    }
    // Screenshots of the airline's own itinerary.
    photos(d.flightImages ?? []);
  }
  if (d.hotels?.length) {
    section("Hotels");
    table(
      [{ label: "City", width: W * 0.16 }, { label: "Hotel", width: W * 0.27 }, { label: d.hotelDistanceLabel ?? "Distance", width: W * 0.17 }, { label: "Check-in", width: W * 0.2 }, { label: "Check-out", width: W * 0.2 }],
      d.hotels.map((h) => [h.city, h.hotel, h.distanceFromHaram, h.checkIn, h.checkOut]),
    );
  }

  // ── Day by day ────────────────────────────────────────────────────────
  if (d.days?.length) {
    section("Day by day");
    table([{ label: "Day", width: 50 }, { label: "Title", width: 150 }, { label: "Details", width: W - 200 }], d.days.map((day) => [String(day.day), day.title, day.description]));
  }

  // ── Inclusions, exclusions and notes ──────────────────────────────────
  for (const [heading, items] of [["Inclusions", d.inclusions ?? []], ["Exclusions", d.exclusions ?? []]] as const) {
    if (!items.length) continue;
    listTable(heading, [...items]);
  }
  if (d.notes) listTable("Notes", [d.notes]);

  // ── How to pay, and what we need ──────────────────────────────────────
  const bank: [string, string | null][] = [["Beneficiary", profile.bank.beneficiary], ["Bank", profile.bank.bankName], ["Account no.", profile.bank.accountNo], ["IFSC", profile.bank.ifsc], ["Branch", profile.bank.branch]];
  const bankRows = bank.filter(([, v]) => v) as [string, string][];
  if (!d.hidePaymentDetails && (bankRows.length || profile.upiId || (d.kind === "QUOTATION" && profile.documentsRequired.length))) {
    section("Payment details");
    ensure(130);
    const y0 = doc.y;
    const bw = profile.upiId ? W * 0.55 : W;
    let by = y0;
    if (bankRows.length) {
      const hh = SIZE + PAD * 2 + 2;
      rect(M, by, bw, hh);
      write("Bank transfer", M + PAD, by + PAD, { w: bw - PAD * 2, bold: true, oneLine: true });
      by += hh;
      for (const [k, v] of bankRows) {
        const h = Math.max(heightOf(v, bw * 0.62 - PAD * 2), SIZE) + PAD * 2;
        rect(M, by, bw, h);
        vlines([M + bw * 0.38], by, h);
        write(k, M + PAD, by + PAD, { w: bw * 0.38 - PAD * 2, color: GREY, oneLine: true });
        write(v, M + bw * 0.38 + PAD, by + PAD, { w: bw * 0.62 - PAD * 2, bold: true });
        by += h;
      }
    }
    if (profile.upiId) {
      const ux = M + (bankRows.length ? bw : 0);
      const uw = W - (bankRows.length ? bw : 0);
      const uh = Math.max(by - y0, 96);
      rect(ux, y0, uw, uh);
      const png = await QRCode.toBuffer(`upi://pay?pa=${encodeURIComponent(profile.upiId)}&pn=${encodeURIComponent(profile.name)}&cu=INR`, { margin: 1, width: 240 });
      doc.image(png, ux + PAD + 2, y0 + PAD + 2, { width: 78 });
      write("Pay by UPI", ux + PAD + 92, y0 + PAD + 2, { w: uw - 92 - PAD * 2, bold: true, oneLine: true });
      write(profile.upiId, ux + PAD + 92, y0 + PAD + 20, { w: uw - 92 - PAD * 2, oneLine: true });
      write("Scan with any UPI app", ux + PAD + 92, y0 + PAD + 38, { w: uw - 92 - PAD * 2, color: GREY });
      by = Math.max(by, y0 + uh);
    }
    doc.y = by;
    if (d.kind === "QUOTATION" && profile.documentsRequired.length) listTable("Documents required", profile.documentsRequired);
  }

  // ── Terms ─────────────────────────────────────────────────────────────
  if (d.terms) {
    section("Terms & conditions");
    for (const t of d.terms.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const isTitle = /^\d+\.\s+\S/.test(t) && t.length < 70;
      const h = heightOf(t, W, isTitle) + (isTitle ? 8 : 2);
      ensure(h);
      if (isTitle) doc.y += 6;
      write(t, M, doc.y, { w: W, bold: isTitle, color: isTitle ? BLACK : GREY });
      doc.y += 2;
    }
  }

  // ── Page footer ───────────────────────────────────────────────────────
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // The footer sits inside the bottom margin; without this pdfkit would start a new page for it.
    doc.page.margins.bottom = 0;
    doc.moveTo(M, doc.page.height - 40).lineTo(M + W, doc.page.height - 40).lineWidth(RULE).strokeColor(LINE_COLOR).stroke();
    write(d.footer, M, doc.page.height - 30, { w: W - 90, color: GREY, oneLine: true });
    write(`Page ${i + 1} of ${range.count}`, M + W - 90, doc.page.height - 30, { w: 90, align: "right", color: GREY, oneLine: true });
  }

  doc.end();
  return done;
}
