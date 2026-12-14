/**
 * Shared look & feel for the portrait PDF reports (executive and partner review):
 * palette and brand colour, page chrome, cover, cards, panels, charts, and the
 * plain-language naming helpers for services, endpoints, screens and failure causes.
 */
import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { fmt } from "./monitorReportPdf.js";
import { SimplePdf, hexColor, measureText, mixColor, wrapText, type PdfColor, type PdfImage } from "./simplePdf.js";
import { readPng } from "./pngImage.js";
import { FlowDoc } from "./flowPdf.js";
import type { FailureCause, ReportQuality, ServiceStats } from "./reportQuality.js";

// ---------------------------------------------------------------------------
// Look & feel
// ---------------------------------------------------------------------------

export const MARGIN = 50;
export const CONTENT_TOP = 78;
export const CONTENT_BOTTOM = 812;
export const RADIUS = 6;

/** Brand colour for accents, charts and the cover: REPORT_BRAND_COLOR=#2563eb */
export function envColor(name: string, fallback: string): PdfColor {
  const v = process.env[name]?.trim() ?? "";
  return /^#?[0-9a-f]{6}$/i.test(v) ? hexColor(v.startsWith("#") ? v : `#${v}`) : hexColor(fallback);
}

export const WHITE = hexColor("#ffffff");
export const BRAND = envColor("REPORT_BRAND_COLOR", "#2563eb");
export const NAVY = hexColor("#0f1f3d");
export const COVER_BG = hexColor("#0b1222");
export const COVER_END = mixColor(BRAND, COVER_BG, 0.72);
export const BLUE = BRAND;
export const INK = hexColor("#1e293b");
export const MUTED = hexColor("#64748b");
export const LINE = hexColor("#e2e8f0");
export const SURFACE = hexColor("#f1f5f9");
export const CARD = hexColor("#f8fafc");

export const TONE = {
  critical: { color: hexColor("#9b1c1c"), bg: hexColor("#f4cccc") },
  warning: { color: hexColor("#7a5b00"), bg: hexColor("#ffe599") },
  healthy: { color: hexColor("#276749"), bg: hexColor("#c6efce") },
  info: { color: BRAND, bg: mixColor(BRAND, WHITE, 0.92) },
  neutral: { color: hexColor("#475569"), bg: SURFACE },
};
export type ToneKey = keyof typeof TONE;

export const THEME = {
  ink: INK,
  muted: MUTED,
  line: hexColor("#7f7f7f"),
  accent: BLUE,
  tableHeaderBg: hexColor("#d0d0d0"),
  tableHeaderText: hexColor("#1a1a1a"),
  stripe: WHITE,
  radius: 0,
};

/** Running header/footer text, updated as sections start. */
export const chrome = { section: "", footer: "", title: "Executive & Operational Report" };

const PARTNER_LOGO_FILES = ["tcp-global.png", "tcp-africa-v2.png", "sfh-rwanda-seal.png", "ict-chamber.png"] as const;

function partnerLogosDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "../../../frontend/src/logos"),
    join(process.cwd(), "frontend/src/logos"),
    join(process.cwd(), "../frontend/src/logos"),
  ];
  return candidates.find((dir) => existsSync(join(dir, "ict-chamber.png"))) ?? candidates[0]!;
}

let cachedPartnerLogos: PdfImage[] | null = null;

/** TCP Foundation, TCP Africa, SFH Rwanda, ICT Chamber — from frontend/src/logos. */
export function partnerLogos(): PdfImage[] {
  if (cachedPartnerLogos) return cachedPartnerLogos;
  const dir = partnerLogosDir();
  cachedPartnerLogos = [];
  for (const name of PARTNER_LOGO_FILES) {
    try {
      const img = readPng(readFileSync(join(dir, name)));
      if (img) cachedPartnerLogos.push(img);
    } catch {
      /* missing file on a slim deploy */
    }
  }
  return cachedPartnerLogos;
}

/** Left-aligned partner logos for the running header (TCP, TCP Africa, SFH, ICT Chamber). */
export function drawHeaderLogos(pdf: SimplePdf, y = 24, maxH = 36): void {
  const logos = partnerLogos();
  if (!logos.length) return;
  let x = MARGIN;
  for (const img of logos) {
    const scale = Math.min(maxH / img.height, 128 / img.width);
    const w = Math.max(1, img.width * scale);
    pdf.image(img, x, y, w, maxH);
    x += w + 14;
  }
}

/** Map a status label (Healthy / Watch / Critical / Compliant / Open …) to a fill tone. */
export function toneFromStatus(label: string): ToneKey {
  const s = label.toLowerCase();
  if (/critical|below|fail|p1/.test(s)) return "critical";
  if (/watch|near|open|timer|warn/.test(s)) return "warning";
  return "healthy";
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export const TZ = "Africa/Kigali";
export const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayIso = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

export function seconds(ms: number): string {
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)} h`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
}

export function minutes(m: number | null): string {
  if (m == null) return "-";
  if (m < 1) return "<1 min";
  if (m < 120) return `${Math.round(m)} min`;
  if (m < 48 * 60) return `${(m / 60).toFixed(1)} h`;
  return `${(m / 1440).toFixed(1)} days`;
}

/** "July - September 2026" for whole calendar months (Kigali time), otherwise exact dates. */
export function periodLabel(range: { from: string; to: string }): string {
  const opts = (o: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions => ({ ...o, timeZone: TZ });
  const from = new Date(range.from);
  const to = new Date(range.to);
  const fromDay = Number(from.toLocaleString("en-GB", opts({ day: "numeric" })));
  const toNextDay = Number(new Date(to.getTime() + 60_000).toLocaleString("en-GB", opts({ day: "numeric" })));
  const month = (d: Date) => d.toLocaleString("en-GB", opts({ month: "long" }));
  const year = (d: Date) => d.toLocaleString("en-GB", opts({ year: "numeric" }));
  if (fromDay === 1 && toNextDay === 1) {
    const sameYear = year(from) === year(to);
    if (month(from) === month(to) && sameYear) return `${month(from)} ${year(from)}`;
    return sameYear ? `${month(from)} - ${month(to)} ${year(to)}` : `${month(from)} ${year(from)} - ${month(to)} ${year(to)}`;
  }
  const full = (d: Date) => d.toLocaleDateString("en-GB", opts({ day: "numeric", month: "short", year: "numeric" }));
  return `${full(from)} - ${full(to)}`;
}

/** Inclusive long dates, e.g. "1 July - 30 September 2026". */
export function periodDates(range: { from: string; to: string }): string {
  const fmt: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric", timeZone: TZ };
  const from = new Date(range.from);
  const to = new Date(range.to);
  const toNext = new Date(to.getTime() + 60_000);
  const inclusive =
    Number(toNext.toLocaleString("en-GB", { day: "numeric", timeZone: TZ })) === 1 ? new Date(to.getTime() - 60_000) : to;
  return `${from.toLocaleDateString("en-GB", fmt)} - ${inclusive.toLocaleDateString("en-GB", fmt)}`;
}

export function reportDate(d = new Date()): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: TZ });
}

// ---------------------------------------------------------------------------
// Plain-language service names
// ---------------------------------------------------------------------------

export const MOCK_PATH = /(mock|sandbox|staging)/i;

export const SERVICE_NAMES: [RegExp, string | ((method: string) => string)][] = [
  [/getcustomertransactions/i, "Customer transactions"],
  [/accounts\/info\/balance/i, "Agency account balance"],
  [/stock-orders\/preview/i, "Stock order preview"],
  [/stock-orders\/[^/]+\/products\/[^/]+\/received/i, "Stock item received"],
  [/stock-orders\/[^/]+\/received/i, "Stock order delivery"],
  [/stock-orders\/?$/i, (m) => (m === "POST" ? "Place stock order" : "Stock orders list")],
  [/auth\/login|\/login$/i, "User login"],
  [/oauth2\/token/i, "Payment provider token"],
  [/intelligrapi\/authenticate/i, "Intelligra sign-in"],
  [/dcc\/stock/i, "Agent stock"],
  [/dcc\/sales/i, "Agent sales"],
  [/users\/me\/integration/i, "User integration"],
  [/communications\/[^/]+\/read/i, "Mark message read"],
  [/communications/i, "Communications"],
  [/coupon-codes/i, "Coupon codes"],
  [/vouchers\/request/i, "Voucher requests"],
  [/agent-merchants/i, "Agent merchants list"],
  [/loan-charges/i, "Loan charges"],
  [/wallet\/history/i, "Wallet history"],
  [/wallet\/balance/i, "Wallet balance"],
  [/\/wallet/i, "Wallet"],
  [/transfer\/validatesend/i, "Transfer validation"],
  [/\/transfer\/?$/i, "Money transfer"],
  [/validate\/biller/i, "Biller validation"],
  [/bill-payment/i, "Bill payment"],
  [/contracts/i, "Contracts"],
  [/kyc\/reset-pin/i, "PIN reset"],
];

/** Friendly name for an endpoint, e.g. "Customer transactions"; mock endpoints are marked. */
export function serviceName(method: string, path: string): string {
  const m = method.toUpperCase();
  let name: string | null = null;
  for (const [re, label] of SERVICE_NAMES) {
    if (re.test(path)) {
      name = typeof label === "function" ? label(m) : label;
      break;
    }
  }
  if (!name) {
    const parts = path
      .split("?")[0]!
      .split("/")
      .filter((p) => p && !/^(api|v\d+|mine|all|\{id\}|<id>)$/i.test(p) && !ID_SEGMENT.test(p) && !/^\d+$/.test(p));
    const words = parts.slice(-2).join(" ").replace(/[-_]+/g, " ").trim();
    name = words ? words.charAt(0).toUpperCase() + words.slice(1) : path;
  }
  return MOCK_PATH.test(path) ? `${name} (mock)` : name;
}

/** An id-like path segment: long alphanumeric with at least one digit (cuid, uuid, numeric). */
export const ID_SEGMENT = /^(?=[a-z]*\d)[0-9a-z-]{20,}$/i;

export function collapseIds(path: string): string {
  return path
    .split("/")
    .map((seg) => (seg === "{id}" || ID_SEGMENT.test(seg) || /^\d{3,}$/.test(seg) ? "<ID>" : seg))
    .join("/");
}

/** Display path with ids collapsed to <ID>. */
export function displayPath(method: string, path: string): string {
  return `${method.toUpperCase()} ${collapseIds(path)}`;
}

export function displayScreen(screen: string): string {
  if (!screen) return "(unknown)";
  if (screen === "/") return "/ (home)";
  return collapseIds(screen);
}

export function shortScreen(screen: string): string {
  const s = displayScreen(screen)
    .replace(/^\/ \(home\)$/, "Home")
    .replace(/^DCC Dashboard Access$/i, "Dashboard")
    .replace(/^Login Screen Setup$/i, "Login Setup")
    .replace(/^Login Screen$/i, "Login");
  if (!s.startsWith("/")) return s;
  const w = s.slice(1).split("/")[0]!.replace(/-/g, " ");
  return w ? w.replace(/\b\w/g, (c) => c.toUpperCase()) : "Home";
}

// ---------------------------------------------------------------------------
// Cause helpers
// ---------------------------------------------------------------------------

export const CAUSE_SHORT: Record<FailureCause, string> = {
  auth: "Auth / session",
  client: "Client / input",
  server: "Server (5xx)",
  network: "No response",
  unclassified: "No status",
};

export const CAUSE_TONE: Record<FailureCause, ToneKey> = {
  auth: "warning",
  client: "warning",
  server: "critical",
  network: "critical",
  unclassified: "neutral",
};

export function causeCount(q: ReportQuality, c: FailureCause): number {
  return q.causes.find((x) => x.cause === c)?.count ?? 0;
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export const SERVICE_SHORT: Record<string, string> = {
  KORALINK: "KoraLink core API",
  MVEND: "MVEND payments",
  DDIN: "DDIN",
  INTEGRA: "Intelligra",
  RESOLVEIT: "ResolveIt",
};
export const svcName = (code: string) => SERVICE_SHORT[code] ?? code;
/** Compact names for table columns. */
export const SERVICE_COL: Record<string, string> = { KORALINK: "KoraLink", MVEND: "MVEND", DDIN: "DDIN", INTEGRA: "Intelligra", RESOLVEIT: "ResolveIt" };

/** Real services (no catch-all bucket), busiest first. */
export function realServices(q?: ReportQuality): ServiceStats[] {
  return (q?.byService ?? []).filter((s) => s.service !== "CUSTOM" && s.requests > 0);
}

export type Status = { label: "ON TARGET" | "NEAR TARGET" | "BELOW TARGET"; detail: string; tone: ToneKey };

// ---------------------------------------------------------------------------
// Page chrome and drawing components
// ---------------------------------------------------------------------------

/** Small rounded-square "K" mark used on the cover and in the page header. */
export function brandMark(pdf: SimplePdf, x: number, y: number, size: number, bg: PdfColor, fg: PdfColor): void {
  pdf.fill(bg);
  pdf.roundRect(x, y, size, size, size * 0.28, "f");
  pdf.text("K", x + size / 2, y + size * 0.2, { size: size * 0.62, bold: true, color: fg, align: "center" });
}

/** Rounded status pill; returns its width. `align: "right"` treats x as the right edge. */
export function pill(
  pdf: SimplePdf,
  label: string,
  x: number,
  y: number,
  colors: { bg: PdfColor; color: PdfColor },
  opts: { size?: number; align?: "left" | "right" } = {}
): number {
  const size = opts.size ?? 7;
  const w = measureText(label, size, true, 0.3) + 14;
  const h = size + 7;
  const px = opts.align === "right" ? x - w : x;
  pdf.fill(colors.bg);
  pdf.roundRect(px, y, w, h, h / 2, "f");
  pdf.text(label, px + w / 2, y + 3.4, { size, bold: true, color: colors.color, align: "center", tracking: 0.3 });
  return w;
}

/** Rounded tinted panel with a thin coloured strip on its left edge. */
export function accentPanel(pdf: SimplePdf, x: number, y: number, w: number, h: number, tone: ToneKey): void {
  pdf.fill(TONE[tone].bg);
  pdf.roundRect(x, y, w, h, RADIUS, "f");
  pdf.fill(TONE[tone].color);
  pdf.roundRect(x, y, RADIUS * 2, h, RADIUS, "f", "left");
  pdf.fill(TONE[tone].bg);
  pdf.rect(x + 3.5, y, RADIUS * 2 - 2.5, h, "f");
}

/** White rounded card with a hairline border. */
export function whiteCard(pdf: SimplePdf, x: number, y: number, w: number, h: number): void {
  pdf.fill(WHITE);
  pdf.stroke(LINE);
  pdf.lineWidth(0.7);
  pdf.roundRect(x, y, w, h, RADIUS, "B");
}

export type CoverKpi = { label: string; value: string };

/** First-page title, subtitle and organisation meta table (July–Sep 2026 layout). */
export function drawTitleBlock(
  doc: FlowDoc,
  opts: {
    title: string;
    projectName: string;
    period: string;
    status: Status;
    range: { from: string; to: string };
  }
): void {
  const titleLines = wrapText(opts.title, doc.contentWidth, 22, true);
  for (const line of titleLines) {
    doc.pdf.text(line, MARGIN, doc.cursorY, { size: 22, bold: true, color: hexColor("#111111") });
    doc.spacer(26);
  }
  doc.pdf.text(`${opts.projectName}  ·  ${opts.period}`, MARGIN, doc.cursorY, { size: 10, color: MUTED });
  doc.spacer(16);
  const organization = process.env.REPORT_ORGANIZATION?.trim() || "Rwanda ICT Chamber";
  const preparedBy = process.env.REPORT_PREPARED_BY?.trim() || "System Administrator & Infrastructure";
  const statusText = `${opts.status.label.replace(/_/g, " ")} · ${opts.status.detail}`;
  const labelBg = hexColor("#f3f3f3");
  doc.table(
    cols(doc.contentWidth, [
      { label: "", frac: 0.2 },
      { label: "", frac: 0.3 },
      { label: "", frac: 0.2 },
      { label: "", frac: 0.3 },
    ]),
    [
      ["Organization", organization, "Reporting period", periodDates(opts.range)],
      ["Prepared by", preparedBy, "Report date", reportDate()],
      ["Application", opts.projectName, "Overall status", statusText],
    ],
    {
      hideHeader: true,
      wrap: true,
      cellSize: 8,
      boldCell: (_r, ci) => ci % 2 === 0,
      cellColor: (_row, ci, ri) => {
        if (ci % 2 === 0) return labelBg;
        if (ri === 2 && ci === 3) return TONE[opts.status.tone].bg;
        return undefined;
      },
      gapAfter: 18,
    }
  );
}

export function paintPage(pdf: SimplePdf): void {
  pdf.fill(WHITE);
  pdf.rect(0, 0, pdf.w, pdf.h, "f");
  drawHeaderLogos(pdf);
}

export function paintFooter(_pdf: SimplePdf, _pageIndex: number, _pageCount: number): void {
  /* Word-style layout: logos live in the header; no running footer. */
}

/**
 * Section heading in the July–Sep document style: large bold title, flowing
 * on the same page unless `newPage` is set.
 */
export function sectionTitle(doc: FlowDoc, title: string, subtitle?: string, newPage = false): void {
  const name = title.replace(/^Appendix [A-Z]:\s*/i, "Appendix: ");
  chrome.section = title;
  if (newPage) doc.newPage();
  else doc.spacer(6);
  doc.ensureSpace(subtitle ? 52 : 36);
  doc.pdf.text(name, MARGIN, doc.cursorY, { size: 18, bold: true, color: hexColor("#111111") });
  doc.spacer(22);
  if (subtitle) {
    doc.pdf.text(subtitle, MARGIN, doc.cursorY, { size: 9.5, color: MUTED });
    doc.spacer(14);
  }
}

export function subTitle(doc: FlowDoc, title: string, keepWith = 70): void {
  doc.spacer(6);
  doc.ensureSpace(keepWith);
  doc.pdf.text(title, MARGIN, doc.cursorY, { size: 10.5, bold: true, color: hexColor("#111111") });
  doc.spacer(16);
}

export type Card = { label: string; value: string; sub?: string; tone?: ToneKey; valueColor?: PdfColor };

/** Row of KPI cards: white, rounded, with a coloured top edge and status dot (one tone per card, or one for the row). */
export function cardRow(doc: FlowDoc, cards: Card[], ruleTones: ToneKey[] | ToneKey = "info", valueSize = 19): void {
  const gap = 10;
  const h = 76;
  doc.ensureSpace(h + 12);
  const y = doc.cursorY;
  const cw = (doc.contentWidth - gap * (cards.length - 1)) / cards.length;
  cards.forEach((c, i) => {
    const x = MARGIN + i * (cw + gap);
    const tone = Array.isArray(ruleTones) ? (ruleTones[i] ?? "info") : ruleTones;
    const accent = TONE[tone].color;
    doc.pdf.fill(accent);
    doc.pdf.roundRect(x, y, cw, h, RADIUS, "f");
    doc.pdf.fill(WHITE);
    doc.pdf.roundRect(x, y + 3, cw, h - 3, RADIUS, "f", "bottom");
    doc.pdf.stroke(LINE);
    doc.pdf.lineWidth(0.7);
    doc.pdf.roundRect(x, y + 3, cw, h - 3, RADIUS, "S", "bottom");
    doc.pdf.fill(accent);
    doc.pdf.circle(x + 13, y + 17, 2.4, "f");
    doc.pdf.text(c.label.toUpperCase(), x + 20, y + 14, { size: 6.6, bold: true, color: MUTED, maxWidth: cw - 28, tracking: 0.4 });
    doc.pdf.text(c.value, x + 11, y + 28, {
      size: valueSize,
      bold: true,
      color: c.valueColor ?? (c.tone ? TONE[c.tone].color : NAVY),
      maxWidth: cw - 18,
    });
    if (c.sub) doc.pdf.text(c.sub, x + 11, y + 56, { size: 7.3, color: MUTED, maxWidth: cw - 18 });
  });
  doc.spacer(h + 12);
}

/** Tinted rounded banner with a coloured left strip: a bold title and a short paragraph. */
export function banner(doc: FlowDoc, title: string, text: string, tone: ToneKey): void {
  const w = doc.contentWidth;
  const lines = wrapText(text, w - 40, 9.5);
  const h = 34 + lines.length * 14 + 10;
  doc.ensureSpace(h + 12);
  const y = doc.cursorY;
  accentPanel(doc.pdf, MARGIN, y, w, h, tone);
  doc.pdf.text(title, MARGIN + 20, y + 13, { size: 11, bold: true, color: TONE[tone].color, maxWidth: w - 34 });
  lines.forEach((l, i) => doc.pdf.text(l, MARGIN + 20, y + 34 + i * 14, { size: 9.5, color: INK }));
  doc.spacer(h + 14);
}

/** Three cards with tinted headers (going well / needs attention / next). */
export function threeColumns(doc: FlowDoc, columns: { title: string; tone: ToneKey; items: string[] }[]): void {
  const gap = 10;
  const cw = (doc.contentWidth - gap * 2) / 3;
  const size = 8.5;
  const lh = 12;
  const headH = 28;
  const wrapped = columns.map((c) => c.items.map((it) => wrapText(it, cw - 32, size)));
  const contentH = Math.max(...wrapped.map((items) => items.reduce((s, l) => s + l.length * lh + 6, 0)));
  const h = headH + 12 + contentH + 8;
  doc.ensureSpace(h + 10);
  const y = doc.cursorY;
  columns.forEach((c, i) => {
    const x = MARGIN + i * (cw + gap);
    whiteCard(doc.pdf, x, y, cw, h);
    doc.pdf.fill(TONE[c.tone].bg);
    doc.pdf.roundRect(x, y, cw, headH, RADIUS, "f", "top");
    doc.pdf.stroke(LINE);
    doc.pdf.lineWidth(0.7);
    doc.pdf.roundRect(x, y, cw, h, RADIUS, "S");
    doc.pdf.fill(TONE[c.tone].color);
    doc.pdf.circle(x + 14, y + headH / 2, 3, "f");
    doc.pdf.text(c.title, x + 23, y + 9, { size: 10, bold: true, color: TONE[c.tone].color, maxWidth: cw - 30 });
    let ly = y + headH + 12;
    wrapped[i]!.forEach((lines) => {
      doc.pdf.fill(TONE[c.tone].color);
      doc.pdf.circle(x + 14, ly + 4, 1.7, "f");
      lines.forEach((l) => {
        doc.pdf.text(l, x + 22, ly, { size, color: INK });
        ly += lh;
      });
      ly += 6;
    });
  });
  doc.spacer(h + 12);
}

export function note(doc: FlowDoc, text: string): void {
  doc.para(text, { size: 7.5, color: MUTED, lineHeight: 10.5 });
}

export function bullets(doc: FlowDoc, items: string[]): void {
  for (const item of items) {
    const lines = wrapText(item, doc.contentWidth - 18, 9.5);
    doc.ensureSpace(lines.length * 14 + 6);
    doc.pdf.fill(BLUE);
    doc.pdf.circle(MARGIN + 4, doc.cursorY + 5, 2, "f");
    lines.forEach((l) => {
      doc.pdf.text(l, MARGIN + 16, doc.cursorY, { size: 9.5, color: INK });
      doc.spacer(14);
    });
    doc.spacer(4);
  }
  doc.spacer(4);
}

export function cols(cw: number, specs: { label: string; frac?: number; align?: "left" | "right" }[]) {
  let used = 0;
  return specs.map((s, i) => {
    const last = i === specs.length - 1;
    const width = last ? cw - used : Math.round(cw * (s.frac ?? 0));
    if (!last) used += width;
    return { label: s.label, width, align: s.align };
  });
}

/** Legend entries (rounded swatch + name), laid out right-to-left from `right`. */
export function legend(pdf: SimplePdf, right: number, y: number, entries: { name: string; color: PdfColor }[]): void {
  let lx = right;
  [...entries].reverse().forEach((s) => {
    lx -= measureText(s.name, 7.5) + 24;
    pdf.fill(s.color);
    pdf.roundRect(lx, y, 8, 8, 2, "f");
    pdf.text(s.name, lx + 12, y - 0.5, { size: 7.5, color: INK });
  });
}

/** Grouped vertical bars on a soft panel (e.g. requests vs incomplete per day). */
export function barFigure(
  doc: FlowDoc,
  labels: string[],
  series: { name: string; color: PdfColor; values: number[] }[],
  caption: string
): void {
  const h = 190;
  doc.ensureSpace(h + 46);
  doc.spacer(26);
  const y = doc.cursorY;
  const x0 = MARGIN + 44;
  const w = doc.contentWidth - 60;
  const plotH = h - 40;
  doc.pdf.fill(CARD);
  doc.pdf.roundRect(MARGIN, y - 24, doc.contentWidth, plotH + 46, RADIUS + 2, "f");
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  for (let i = 0; i <= 4; i++) {
    const v = (top / 4) * i;
    const gy = y + plotH - (v / top) * plotH;
    doc.pdf.stroke(i === 0 ? hexColor("#cbd5e1") : LINE);
    doc.pdf.lineWidth(i === 0 ? 0.8 : 0.5);
    doc.pdf.line(x0, gy, x0 + w, gy);
    doc.pdf.text(fmt(v), x0 - 6, gy - 4, { size: 7, color: MUTED, align: "right" });
  }
  const groupW = w / Math.max(labels.length, 1);
  const barW = Math.min(16, (groupW - 6) / series.length);
  labels.forEach((label, i) => {
    const gx = x0 + i * groupW + (groupW - barW * series.length) / 2;
    series.forEach((s, si) => {
      const v = s.values[i] ?? 0;
      const bh = (v / top) * plotH;
      if (bh <= 0) return;
      doc.pdf.fill(s.color);
      doc.pdf.roundRect(gx + si * barW, y + plotH - bh, barW - 1.5, bh, Math.min(2.5, bh), "f", "top");
    });
    doc.pdf.text(label, x0 + i * groupW + groupW / 2, y + plotH + 6, { size: 7, color: MUTED, align: "center" });
  });
  legend(doc.pdf, x0 + w, y - 14, series);
  doc.spacer(h - 6);
  note(doc, caption);
}

/** Horizontal paired bars (e.g. average vs P95 response time). */
export function pairedHBars(doc: FlowDoc, rows: { label: string; a: number; b: number }[], names: [string, string], caption: string): void {
  const rowH = 30;
  const h = rows.length * rowH + 40;
  doc.ensureSpace(h + 30);
  const y = doc.cursorY;
  const labelW = 150;
  const x0 = MARGIN + labelW;
  const w = doc.contentWidth - labelW - 44;
  const max = Math.max(1, ...rows.flatMap((r) => [r.a, r.b]));
  const colA = NAVY;
  const colB = BRAND;
  rows.forEach((r, i) => {
    const ry = y + i * rowH;
    doc.pdf.text(r.label, x0 - 8, ry + 6, { size: 8, color: INK, align: "right", maxWidth: labelW - 10 });
    doc.pdf.fill(SURFACE);
    doc.pdf.roundRect(x0, ry + 2, w, 21, 3, "f");
    doc.pdf.fill(colA);
    doc.pdf.roundRect(x0, ry + 2, Math.max(2, (r.a / max) * w), 10, 2.5, "f");
    doc.pdf.text(seconds(r.a), x0 + (r.a / max) * w + 4, ry + 2.5, { size: 7, color: INK });
    doc.pdf.fill(colB);
    doc.pdf.roundRect(x0, ry + 13, Math.max(2, (r.b / max) * w), 10, 2.5, "f");
    doc.pdf.text(seconds(r.b), x0 + (r.b / max) * w + 4, ry + 14, { size: 7, color: BRAND });
  });
  const ly = y + rows.length * rowH + 6;
  doc.pdf.fill(colA);
  doc.pdf.roundRect(x0, ly, 8, 8, 2, "f");
  doc.pdf.text(names[0], x0 + 12, ly - 0.5, { size: 7.5, color: INK });
  doc.pdf.fill(colB);
  doc.pdf.roundRect(x0 + 140, ly, 8, 8, 2, "f");
  doc.pdf.text(names[1], x0 + 152, ly - 0.5, { size: 7.5, color: INK });
  doc.spacer(h - 6);
  note(doc, caption);
}
