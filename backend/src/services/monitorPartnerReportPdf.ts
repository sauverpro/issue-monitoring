/**
 * Partner Review Report (portrait, shared with partners).
 *
 * One report for every partner: mobile-app usage and user activity, API requests
 * with success and failures split by cause, a review of each service the app
 * depends on (KoraLink core and third-party providers), incidents and recovery,
 * and joint actions. Uses the executive report's look (reportKit).
 *
 * Privacy: only counts are shown, never agent names, phones or ids, and
 * operations are named in plain language, never by raw API path.
 */
import type { Pool } from "pg";
import type { DateRange } from "./monitorJourney.js";
import { getProjectPerformance, getReportBehavior } from "./monitorInsights.js";
import { getReportOverview } from "./monitorReports.js";
import { fmt, formatDuration, type Behavior, type Overview, type Performance } from "./monitorReportPdf.js";
import { A4_PORTRAIT, SimplePdf, hexColor } from "./simplePdf.js";
import { FlowDoc } from "./flowPdf.js";
import { evaluateProjectFunnels, type FunnelResult } from "./featureFunnels.js";
import { getIncidentReport, type IncidentReport } from "./reliability.js";
import { DEFAULT_TARGETS, getReliabilityTargets, targetFor, verdict, type ReliabilityTargets } from "./reliabilityTargets.js";
import { CAUSE_MEANING, getReportQuality, type FailureCause, type ReportQuality, type ServiceStats } from "./reportQuality.js";
import { getPartnerActivity, type PartnerActivity, type PartnerOperation } from "./partnerActivity.js";
import {
  BRAND,
  CAUSE_SHORT,
  CAUSE_TONE,
  CONTENT_BOTTOM,
  CONTENT_TOP,
  MARGIN,
  NAVY,
  THEME,
  TONE,
  barFigure,
  bullets,
  cardRow,
  causeCount,
  chrome,
  cols,
  dayIso,
  drawTitleBlock,
  minutes,
  toneFromStatus,
  note,
  paintFooter,
  paintPage,
  pct,
  periodLabel,
  realServices,
  seconds,
  sectionTitle,
  serviceName,
  shortScreen,
  subTitle,
  svcName,
  threeColumns,
  type Status,
  type ToneKey,
} from "./reportKit.js";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => MONTH_NAMES[Number(ym.slice(5, 7)) - 1] ?? ym;

type Rating = { label: "Healthy" | "Watch" | "Critical"; tone: ToneKey };

/** Healthy = meets the target, Watch = within 2 points, Critical = further below. */
function rateAgainst(value: number, target: number): Rating {
  const v = verdict(value, target);
  if (v === "on") return { label: "Healthy", tone: "healthy" };
  if (v === "near") return { label: "Watch", tone: "warning" };
  return { label: "Critical", tone: "critical" };
}

const latencyTone = (ms: number | null): ToneKey | undefined =>
  ms == null ? undefined : ms <= 800 ? "healthy" : ms <= 1500 ? "warning" : "critical";

export type PartnerReportInput = {
  projectName: string;
  overview: Overview;
  behavior: Behavior;
  performance: Performance;
  quality: ReportQuality;
  activity: PartnerActivity;
  incidents: IncidentReport;
  featureFunnels: { name: string; feature: string; result: FunnelResult }[];
  targets?: ReliabilityTargets;
};

export async function exportPartnerReportPdf(
  pool: Pool,
  projectId: string,
  projectName: string,
  range: DateRange
): Promise<{ filename: string; buffer: Buffer }> {
  const [overview, behavior, performance, quality, activity, incidents, featureFunnels, targets] = await Promise.all([
    getReportOverview(pool, projectId, range),
    getReportBehavior(pool, projectId, range),
    getProjectPerformance(pool, projectId, range),
    getReportQuality(pool, projectId, range),
    getPartnerActivity(pool, projectId, range),
    getIncidentReport(pool, projectId, range),
    evaluateProjectFunnels(pool, projectId, range),
    getReliabilityTargets(pool, projectId),
  ]);
  const buffer = renderPartnerReportPdf({ projectName, overview, behavior, performance, quality, activity, incidents, featureFunnels, targets });
  const stamp = range.from.toISOString().slice(0, 10);
  const slug = projectName.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
  return { filename: `partner-review-report-${slug}-${stamp}.pdf`, buffer };
}

/** Plain-language operation name, merged when two grouped paths map to the same name. */
function operationRows(ops: PartnerOperation[]): (Omit<PartnerOperation, "path" | "method"> & { name: string })[] {
  const byName = new Map<string, Omit<PartnerOperation, "path" | "method"> & { name: string }>();
  for (const o of ops) {
    const name = serviceName(o.method, o.path);
    const cur = byName.get(name);
    if (cur) {
      cur.requests += o.requests;
      cur.successful += o.successful;
      cur.serviceFailures += o.serviceFailures;
      cur.clientRejections += o.clientRejections;
      cur.users = Math.max(cur.users, o.users);
      cur.p95Ms = Math.max(cur.p95Ms ?? 0, o.p95Ms ?? 0) || null;
    } else {
      byName.set(name, { name, service: o.service, requests: o.requests, successful: o.successful, serviceFailures: o.serviceFailures, clientRejections: o.clientRejections, p95Ms: o.p95Ms, users: o.users });
    }
  }
  return [...byName.values()].sort((a, b) => b.requests - a.requests);
}

export function renderPartnerReportPdf(input: PartnerReportInput): Buffer {
  const { projectName, overview, behavior, performance, quality: q, activity, incidents, featureFunnels } = input;
  const T = input.targets ?? DEFAULT_TARGETS;
  const isOwn = (service: string) => T.coreServices.includes(service.toUpperCase());
  const kind = (service: string) => (isOwn(service) ? "Core platform" : "Partner service");
  const period = periodLabel(overview.range);
  const k = overview.kpis;

  const users = k.users.value;
  const sessions = k.sessions.value;
  const requests = q.totalRequests;
  const successful = requests - q.incomplete;
  const successRate = requests ? successful / requests : 0;
  const availability = q.serviceAvailability;
  const friction = causeCount(q, "auth") + causeCount(q, "client");
  const serviceSide = causeCount(q, "server") + causeCount(q, "network");
  const services = realServices(q);
  const ofIncomplete = (n: number) => pct(n / Math.max(q.incomplete, 1), 0);
  const loginRate = activity.logins.attempts ? activity.logins.succeeded / activity.logins.attempts : null;

  const v = verdict(availability, T.overall);
  const status: Status = {
    label: v === "on" ? "ON TARGET" : v === "near" ? "NEAR TARGET" : "BELOW TARGET",
    detail: `${pct(availability, 2)} vs ${T.phase.toLowerCase()} target ${pct(T.overall, 0)}`,
    tone: v === "on" ? "healthy" : v === "near" ? "warning" : "critical",
  };

  const pdf = new SimplePdf(A4_PORTRAIT);
  chrome.title = "Partner Review Report";
  chrome.section = "Executive Summary";
  chrome.footer = `Partner Review Report  ·  ${projectName}  ·  ${period}`;
  const doc = new FlowDoc(pdf, {
    marginX: MARGIN,
    contentTop: CONTENT_TOP,
    contentBottom: CONTENT_BOTTOM,
    theme: THEME,
    onNewPage: (p) => paintPage(p),
  });
  const cw = doc.contentWidth;
  drawTitleBlock(doc, {
    title: `KoraLink ${projectName} Partner Review Report`,
    projectName,
    period,
    status,
    range: overview.range,
  });

  const ratedServices = services.filter((s) => s.requests >= 50);
  const weakest = [...ratedServices].sort((a, b) => a.availability - b.availability)[0];
  const strongest = [...ratedServices].sort((a, b) => b.availability - a.availability)[0];
  const peakMonth = [...activity.months].sort((a, b) => b.activeUsers - a.activeUsers)[0];
  const peakHour = [...activity.hours].sort((a, b) => b.requests - a.requests)[0];

  // ── Executive Summary ────────────────────────────────────────────────
  sectionTitle(doc, "Executive Summary");
  doc.para(
    `${fmt(users)} agents used the ${projectName} mobile app in ${period}, across ${fmt(sessions)} sessions. ` +
      `The app made ${fmt(requests)} API requests to the KoraLink platform and partner services: ${pct(successRate, 1)} completed successfully, ` +
      `and ${pct(availability, 2)} were answered without a server-side failure. Most requests that did not complete were rejected sign-ins, expired sessions or invalid input (${ofIncomplete(friction)}), not outages.`
  );

  subTitle(doc, `${projectName} Usage`);
  const availR = rateAgainst(availability, T.overall);
  doc.table(
    cols(cw, [
      { label: "No.", frac: 0.08 },
      { label: "Parameter", frac: 0.3 },
      { label: "Result", frac: 0.16 },
      { label: "Status", frac: 0.14 },
      { label: "Comments" },
    ]),
    [
      ["1", "Active users", fmt(users), "Healthy", peakMonth ? `Busiest month: ${monthName(peakMonth.month)}.` : "Users with at least one authenticated session."],
      ["2", "Sessions", fmt(sessions), "Healthy", users ? `${(sessions / users).toFixed(1)} per user.` : ""],
      ["3", "User actions", fmt(k.actions.value), "Healthy", sessions ? `${(k.actions.value / sessions).toFixed(1)} per session.` : ""],
      ["4", "Average session", formatDuration(k.avgDurationMs.value), "Healthy", peakHour && peakHour.requests ? `Peak hour ${peakHour.hour}:00-${peakHour.hour + 1}:00.` : ""],
      ["5", "API requests", fmt(requests), "Healthy", `Across ${services.length} services.`],
      ["6", "Completed successfully", fmt(successful), "Healthy", `${pct(successRate, 1)} of requests.`],
      ["7", "Did not complete", fmt(q.incomplete), q.incomplete ? "Watch" : "Healthy", `${ofIncomplete(friction)} rejected, ${ofIncomplete(serviceSide)} service.`],
      ["8", "Service availability", pct(availability, 2), availR.label, `Target ${pct(T.overall, 0)}.`],
    ],
    {
      wrap: true,
      cellSize: 8,
      cellColor: (row, ci) => (ci === 3 ? TONE[toneFromStatus(row[3] ?? "")].bg : undefined),
    }
  );

  const highlights: string[] = [];
  if (strongest) highlights.push(`${svcName(strongest.service)} answered ${pct(strongest.availability)} of its requests without a service failure.`);
  if (peakMonth) highlights.push(`Usage grew to ${fmt(peakMonth.activeUsers)} active agents in ${monthName(peakMonth.month)}.`);
  highlights.push(`Server (5xx) errors were only ${ofIncomplete(causeCount(q, "server"))} of requests that did not complete.`);
  if (incidents.summary.total) highlights.push(`Half of the incidents recovered within ${minutes(incidents.summary.medianResolutionMinutes)}.`);

  const improve: string[] = [];
  if (weakest && verdict(weakest.availability, targetFor(T, weakest.service)) !== "on") {
    improve.push(`${svcName(weakest.service)}: ${pct(1 - weakest.availability, 0)} of calls failed on the service side.`);
  }
  if (loginRate != null && loginRate < 0.85) improve.push(`Sign-in: ${pct(1 - loginRate, 0)} of login attempts did not succeed.`);
  if (performance.kpis.p95Ms > 1500) improve.push(`Speed: 1 in 20 requests took longer than ${seconds(performance.kpis.p95Ms)}.`);
  if (causeCount(q, "network")) improve.push(`${fmt(causeCount(q, "network"))} requests got no response (timeouts or weak connectivity).`);

  const next = [
    "Agree an owner and date for each action in Section 5.",
    "Review timeouts and retries on the slowest operations together.",
    "Compare the same measures in the next review.",
  ];
  threeColumns(doc, [
    { title: "Highlights", tone: "healthy", items: highlights.slice(0, 4) },
    { title: "Areas to improve", tone: "warning", items: improve.slice(0, 4) },
    { title: "Joint next steps", tone: "info", items: next },
  ]);

  // ── 1. Mobile app usage ──────────────────────────────────────────────
  sectionTitle(doc, "1. Mobile App Usage & User Activity");
  doc.para(
    `${fmt(users)} agents used the app over ${fmt(sessions)} sessions and ${fmt(k.actions.value)} recorded actions; the average session lasted ${formatDuration(k.avgDurationMs.value)}. ` +
      (q.sessionsTotal ? `${pct(q.sessionsCompletedWork / q.sessionsTotal, 0)} of sessions completed at least one successful request beyond signing in.` : "")
  );

  subTitle(doc, "Month by month");
  doc.table(
    cols(cw, [
      { label: "Month", frac: 0.17 },
      { label: "Active users", frac: 0.15, align: "right" },
      { label: "Sessions", frac: 0.14, align: "right" },
      { label: "User actions", frac: 0.15, align: "right" },
      { label: "API requests", frac: 0.16, align: "right" },
      { label: "Completed", align: "right" },
    ]),
    activity.months.map((m) => [
      monthName(m.month),
      fmt(m.activeUsers),
      fmt(m.sessions),
      m.actions ? fmt(m.actions) : "-",
      m.requests ? fmt(m.requests) : "-",
      m.requests ? pct(m.successful / m.requests, 1) : "-",
    ]),
    { boldCell: (_r, ci) => ci === 0 }
  );
  const untracked = activity.months.filter((m) => m.requests === 0 && m.sessions > 0).map((m) => monthName(m.month));
  note(
    doc,
    `An agent active in several months is counted in each month, so monthly users add up to more than the ${fmt(users)} unique agents for the period.` +
      (untracked.length ? ` API and action tracking were not yet enabled in ${untracked.join(" and ")}, so only app sessions are shown there.` : "")
  );

  if (activity.weeks.length > 1) {
    barFigure(
      doc,
      activity.weeks.map((w) => dayIso(w.week)),
      [{ name: "Active users", color: BRAND, values: activity.weeks.map((w) => w.activeUsers) }],
      "Figure 1. Agents using the app each week (weeks start on Monday; agents who called the API that week)."
    );
  }

  if (activity.hours.some((h) => h.requests > 0)) {
    barFigure(
      doc,
      activity.hours.map((h) => String(h.hour)),
      [
        { name: "API requests", color: hexColor("#bfd3f3"), values: activity.hours.map((h) => h.requests) },
        { name: "Did not complete", color: hexColor("#e8a19a"), values: activity.hours.map((h) => h.incomplete) },
      ],
      `Figure 2. When agents use the app: API requests by hour of day (Kigali time)${peakHour ? `; busiest hour ${peakHour.hour}:00-${peakHour.hour + 1}:00` : ""}.`
    );
  }

  // Screens by plain name; routes that map to the same name are merged.
  const screenMap = new Map<string, { views: number; users: number }>();
  for (const s of behavior.screens) {
    const name = shortScreen(s.screen);
    const cur = screenMap.get(name) ?? { views: 0, users: 0 };
    cur.views += s.views;
    cur.users = Math.max(cur.users, s.users);
    screenMap.set(name, cur);
  }
  const screens = [...screenMap.entries()].sort((a, b) => b[1].views - a[1].views).slice(0, 8);
  if (screens.length) {
    subTitle(doc, "Most used screens");
    doc.table(
      cols(cw, [{ label: "Screen", frac: 0.5 }, { label: "Views", frac: 0.2, align: "right" }, { label: "Agents", align: "right" }]),
      screens.map(([name, s]) => [name, fmt(s.views), s.users ? fmt(s.users) : "-"]),
      { boldCell: (_r, ci) => ci === 0 }
    );
  }

  if (activity.logins.attempts) {
    subTitle(doc, "Signing in", 100);
    cardRow(
      doc,
      [
        { label: "Login attempts", value: fmt(activity.logins.attempts), sub: `By ${fmt(activity.logins.users)} agents` },
        { label: "Successful logins", value: fmt(activity.logins.succeeded), sub: `${pct(loginRate ?? 0, 0)} of attempts`, tone: (loginRate ?? 0) >= 0.85 ? "healthy" : "warning" },
        { label: "Agents with 3+ failures", value: fmt(q.login.usersFailedRepeatedly), sub: "Often a forgotten PIN", tone: "warning" },
      ],
      ["info", (loginRate ?? 0) >= 0.85 ? "healthy" : "warning", "warning"]
    );
  }

  if (featureFunnels.length) {
    subTitle(doc, "Business flows");
    doc.table(
      cols(cw, [{ label: "Flow", frac: 0.36 }, { label: "Started", frac: 0.14, align: "right" }, { label: "Completed", frac: 0.15, align: "right" }, { label: "Completion", frac: 0.15, align: "right" }, { label: "Biggest drop" }]),
      featureFunnels.map((f) => [
        f.name,
        fmt(f.result.started),
        fmt(f.result.completed),
        f.result.started ? pct(f.result.completionRate, 0) : "-",
        f.result.biggestDrop ? `${f.result.biggestDrop.to} (${pct(f.result.biggestDrop.rate, 0)})` : "-",
      ]),
      { boldCell: (_r, ci) => ci === 0 }
    );
  }

  // ── 2. API requests ──────────────────────────────────────────────────
  sectionTitle(doc, "2. API Requests: Success & Failures");
  doc.para(
    `Every request the app makes is recorded with its result. Of ${fmt(requests)} requests, ${fmt(successful)} (${pct(successRate, 1)}) completed successfully. ` +
      `The ${fmt(q.incomplete)} that did not complete are split by cause below, because they mean different things: a rejected sign-in or invalid input is a product or integration issue, ` +
      `while a server error or a missing response is a reliability issue. Counting only the latter, service availability was ${pct(availability, 2)}. ` +
      `95% of requests were answered within ${seconds(performance.kpis.p95Ms)}; Section 3 shows each service's speed.`
  );
  cardRow(
    doc,
    [
      { label: "Completed", value: pct(successRate, 1), sub: `${fmt(successful)} requests`, tone: "healthy" },
      { label: "Rejected (login / input)", value: fmt(friction), sub: `${pct(friction / Math.max(requests, 1), 1)} of requests`, tone: "warning" },
      { label: "Service failures", value: fmt(serviceSide), sub: `5xx or no response · ${pct(serviceSide / Math.max(requests, 1), 1)}`, tone: "critical" },
      { label: "No status recorded", value: fmt(causeCount(q, "unclassified")), sub: "Cause unknown", tone: "neutral" },
    ],
    ["healthy", "warning", "critical", "neutral"],
    17
  );

  subTitle(doc, "Requests that did not complete, by cause");
  const causes = q.causes.filter((c) => c.count > 0);
  doc.table(
    cols(cw, [{ label: "Cause", frac: 0.2 }, { label: "Requests", frac: 0.12, align: "right" }, { label: "Share", frac: 0.1, align: "right" }, { label: "Agents", frac: 0.1, align: "right" }, { label: "What it means" }]),
    causes.map((c) => [CAUSE_SHORT[c.cause], fmt(c.count), pct(c.share, 0), fmt(c.users), CAUSE_MEANING[c.cause as FailureCause]]),
    {
      wrap: true,
      boldCell: (_r, ci) => ci === 0,
      textColor: (_r, ci, ri) => (ci === 0 ? TONE[CAUSE_TONE[causes[ri]!.cause]].color : undefined),
    }
  );
  if (q.testTraffic.requests) note(doc, `${fmt(q.testTraffic.requests)} requests to test (mock / sandbox) endpoints are excluded from all figures.`);

  if (activity.weeks.length > 1) {
    barFigure(
      doc,
      activity.weeks.map((w) => dayIso(w.week)),
      [
        { name: "API requests", color: hexColor("#bfd3f3"), values: activity.weeks.map((w) => w.requests) },
        { name: "Completed", color: TONE.healthy.color, values: activity.weeks.map((w) => w.successful) },
        { name: "Service failures", color: TONE.critical.color, values: activity.weeks.map((w) => w.serviceFailures) },
      ],
      "Figure 3. API requests per week: total, completed successfully, and failed on the service side."
    );
  }

  // ── 3. Service by service ────────────────────────────────────────────
  sectionTitle(doc, "3. Service-by-Service Review", "KoraLink core platform and the partner services the app calls");
  const incBy = new Map(incidents.byService.map((r) => [r.service, r]));
  const svcRating = (s: ServiceStats) => rateAgainst(s.availability, targetFor(T, s.service));
  doc.table(
    cols(cw, [
      { label: "Service", frac: 0.22 },
      { label: "Type", frac: 0.16 },
      { label: "Requests", frac: 0.11, align: "right" },
      { label: "Completed", frac: 0.12, align: "right" },
      { label: "Availability", frac: 0.13, align: "right" },
      { label: "P95", frac: 0.1, align: "right" },
      { label: "Rating" },
    ]),
    services.map((s) => [svcName(s.service), kind(s.service), fmt(s.requests), pct(1 - s.incompleteRate, 1), pct(s.availability, 1), s.p95Ms == null ? "-" : seconds(s.p95Ms), svcRating(s).label]),
    {
      boldCell: (_r, ci) => ci === 0,
      textColor: (_r, ci, ri) => (ci === 4 ? TONE[svcRating(services[ri]!).tone].color : ci === 5 ? (latencyTone(services[ri]!.p95Ms) ? TONE[latencyTone(services[ri]!.p95Ms)!].color : undefined) : undefined),
      badge: (_r, ci, ri) => (ci === 6 ? TONE[svcRating(services[ri]!).tone] : undefined),
    }
  );
  note(
    doc,
    `Completed = finished successfully. Availability = not failed on the service side (5xx or no response). Targets for this ${T.phase.toLowerCase()} phase: core platform ${pct(T.core, 0)}, partner services ${pct(T.thirdParty, 0)}; long-term goal ${pct(T.longTerm, 1)}.`
  );

  const opsBy = new Map<string, ReturnType<typeof operationRows>>();
  for (const s of services) opsBy.set(s.service, operationRows(activity.operations.filter((o) => o.service === s.service)));

  for (const s of services) {
    const r = svcRating(s);
    const target = targetFor(T, s.service);
    subTitle(doc, `${svcName(s.service)}  ·  ${kind(s.service)}`, 190);
    cardRow(
      doc,
      [
        { label: "Requests", value: fmt(s.requests), sub: `${fmt(s.users)} agents` },
        { label: "Completed", value: pct(1 - s.incompleteRate, 1), sub: `${fmt(s.requests - s.incomplete)} requests`, tone: "healthy" },
        { label: "Availability", value: pct(s.availability, 1), sub: `Target ${pct(target, 0)} · ${r.label}`, tone: r.tone },
        { label: "Typical response (P95)", value: s.p95Ms == null ? "-" : seconds(s.p95Ms), sub: s.p50Ms == null ? "" : `Median ${seconds(s.p50Ms)}`, tone: latencyTone(s.p95Ms) },
      ],
      ["info", "healthy", r.tone, latencyTone(s.p95Ms) ?? "neutral"],
      16
    );
    const ops = opsBy.get(s.service) ?? [];
    if (ops.length) {
      doc.table(
        cols(cw, [
          { label: "Operation", frac: 0.33 },
          { label: "Requests", frac: 0.12, align: "right" },
          { label: "Completed", frac: 0.13, align: "right" },
          { label: "Service fail.", frac: 0.14, align: "right" },
          { label: "Rejected", frac: 0.13, align: "right" },
          { label: "P95", align: "right" },
        ]),
        ops.map((o) => [
          o.name,
          fmt(o.requests),
          pct(o.successful / Math.max(o.requests, 1), 0),
          fmt(o.serviceFailures),
          fmt(o.clientRejections),
          o.p95Ms == null ? "-" : seconds(o.p95Ms),
        ]),
        {
          cellSize: 8,
          boldCell: (_r, ci) => ci === 0,
          textColor: (_r, ci, ri) => {
            const o = ops[ri]!;
            if (ci === 2) return o.successful / Math.max(o.requests, 1) < 0.7 ? TONE.critical.color : undefined;
            if (ci === 3) return o.serviceFailures / Math.max(o.requests, 1) > 0.1 ? TONE.critical.color : undefined;
            if (ci === 5) return latencyTone(o.p95Ms) === "critical" ? TONE.critical.color : undefined;
            return undefined;
          },
        }
      );
    }
    const inc = incBy.get(s.service);
    const worstOp = [...ops].filter((o) => o.requests >= 20).sort((a, b) => b.serviceFailures / b.requests - a.serviceFailures / a.requests)[0];
    const parts: string[] = [];
    parts.push(
      verdict(s.availability, target) === "on"
        ? `${svcName(s.service)} met its ${pct(target, 0)} target.`
        : `${svcName(s.service)} is ${pct(target - s.availability, 1)} below its ${pct(target, 0)} target.`
    );
    if (worstOp && worstOp.serviceFailures) {
      parts.push(`The operation with the most service failures is ${worstOp.name} (${pct(worstOp.serviceFailures / worstOp.requests, 0)} of its calls).`);
    }
    if (s.clientRejections) parts.push(`${fmt(s.clientRejections)} requests were rejected because of the request itself (sign-in, session or input).`);
    if (inc && inc.incidents) parts.push(`${fmt(inc.incidents)} incidents; half recovered within ${minutes(inc.medianResolutionMinutes)}.`);
    parts.push(`${fmt(s.usersAffected)} of ${fmt(s.users)} agents hit at least one request that did not complete.`);
    doc.para(parts.join(" "), { size: 9 });
    doc.spacer(6);
  }

  // ── 4. Incidents ─────────────────────────────────────────────────────
  sectionTitle(doc, "4. Incidents & Recovery");
  const sum = incidents.summary;
  doc.para(
    "An incident opens automatically when a service's failure rate stays above its alert threshold, and closes when it recovers. " +
      "Short incidents are common on busy services and usually clear without intervention; long ones point to a provider outage or a configuration problem."
  );
  cardRow(
    doc,
    [
      { label: "Incidents", value: fmt(sum.total), sub: ["P1", "P2", "P3"].map((p) => `${sum.bySeverity[p] ?? 0} ${p}`).join(" · "), tone: sum.total ? "warning" : "healthy" },
      { label: "Median time to recover", value: minutes(sum.medianResolutionMinutes), sub: `90% within ${minutes(sum.p90ResolutionMinutes)}`, tone: "info" },
      { label: "Combined incident time", value: minutes(sum.downtimeMinutes), sub: "All services added together", tone: "neutral" },
    ],
    [sum.total ? "warning" : "healthy", "info", "neutral"]
  );
  const incRows = incidents.byService.filter((r) => r.incidents > 0 || services.some((s) => s.service === r.service));
  if (incRows.length) {
    doc.table(
      cols(cw, [
        { label: "Service", frac: 0.21 },
        { label: "Incidents", frac: 0.11, align: "right" },
        { label: "P1 / P2 / P3", frac: 0.16, align: "right" },
        { label: "Median fix", frac: 0.13, align: "right" },
        { label: "Longest", frac: 0.12, align: "right" },
        { label: "Open time", frac: 0.13, align: "right" },
        { label: "Uptime", align: "right" },
      ]),
      incRows.map((r) => [
        svcName(r.service),
        fmt(r.incidents),
        `${r.bySeverity.P1 ?? 0}/${r.bySeverity.P2 ?? 0}/${r.bySeverity.P3 ?? 0}`,
        minutes(r.medianResolutionMinutes),
        minutes(r.longestMinutes),
        minutes(r.downtimeMinutes),
        pct(r.availability, 1),
      ]),
      {
        boldCell: (_r, ci) => ci === 0,
        textColor: (_r, ci, ri) => (ci === 6 ? TONE[rateAgainst(incRows[ri]!.availability, targetFor(T, incRows[ri]!.service)).tone].color : undefined),
      }
    );
    note(doc, "P1 = most severe. Median fix = typical time from an incident opening to recovery. Open time = total time with an open incident; Uptime = the rest of the period. Incident time on different services can overlap.");
  }

  // ── 5. Joint actions ─────────────────────────────────────────────────
  sectionTitle(doc, "5. Joint Actions & Next Review");
  doc.para("Actions are listed by owner. Each is tied to a measure in this report, so progress can be checked in the next review.");
  const actions: [string, string, string][] = [];
  for (const s of [...services].sort((a, b) => a.availability - b.availability)) {
    if (verdict(s.availability, targetFor(T, s.service)) === "on") continue;
    const ops = opsBy.get(s.service) ?? [];
    const worstOp = [...ops].filter((o) => o.requests >= 20).sort((a, b) => b.serviceFailures / b.requests - a.serviceFailures / a.requests)[0];
    actions.push([
      svcName(s.service),
      worstOp ? `Find why ${worstOp.name} fails or times out, and agree response-time limits` : "Find the source of service failures and agree response-time limits",
      `Availability ${pct(s.availability, 1)} vs target ${pct(targetFor(T, s.service), 0)}; ${fmt(s.usersAffected)} agents affected.`,
    ]);
  }
  if (loginRate != null && loginRate < 0.85) {
    actions.push(["KoraLink app team", "Improve sign-in: clearer PIN errors, session refresh, account recovery", `${pct(1 - loginRate, 0)} of login attempts failed; ${fmt(q.login.usersFailedRepeatedly)} agents failed 3+ times.`]);
  }
  const slow = services.filter((s) => (s.p95Ms ?? 0) > 1500).map((s) => svcName(s.service));
  if (slow.length) actions.push([slow.length > 2 ? "All service owners" : slow.join(" & "), "Set timeouts and retries, and speed up the slowest operations", `1 in 20 requests is slower than 1.5 s on ${slow.join(", ")}.`]);
  if (causeCount(q, "unclassified")) actions.push(["KoraLink app team", "Record the HTTP status on every failed request", `${fmt(causeCount(q, "unclassified"))} failures had no status, so their cause is unknown.`]);
  doc.table(cols(cw, [{ label: "Owner", frac: 0.2 }, { label: "Action", frac: 0.42 }, { label: "Why (from this report)" }]), actions, {
    wrap: true,
    boldCell: (_r, ci) => ci === 0,
  });

  subTitle(doc, "What the next review will show");
  bullets(doc, [
    "The same measures for the next period, next to this period's figures, so changes are visible.",
    "Availability per service against its target, with the operations that improved or got worse.",
    "Progress on each action above, with its owner.",
  ]);
  doc.callout(
    "Summary",
    `In ${period} the app served ${fmt(users)} agents and ${pct(successRate, 1)} of its ${fmt(requests)} API requests completed successfully. Service availability was ${pct(availability, 2)} against the ${T.phase.toLowerCase()} target of ${pct(T.overall, 0)} (${status.label.toLowerCase()}).` +
      (weakest && verdict(weakest.availability, targetFor(T, weakest.service)) !== "on" ? ` The biggest gain is available on ${svcName(weakest.service)}.` : "") +
      " Working through the actions above together should lift both availability and the share of requests that complete.",
    { bg: TONE.neutral.bg, accent: NAVY, titleColor: NAVY }
  );

  // ── Glossary ─────────────────────────────────────────────────────────
  sectionTitle(doc, "Appendix A: Glossary");
  const glossary: [string, string][] = [
    ["Active user / agent", "A person who signed in and used the app at least once in the period. Counts only; no identities are included in this report."],
    ["Session", "One visit to the app, from opening it to leaving."],
    ["User action", "A tap, screen view or other step recorded in the app."],
    ["API request", "One call from the app to the KoraLink platform or a partner service."],
    ["Completed", "The request returned a successful answer."],
    ["Rejected", "The service refused the request because of the request itself: wrong PIN, expired session or invalid input."],
    ["Service failure", "The service returned a server error (5xx) or no answer at all (timeout or unreachable)."],
    ["Availability", "Share of requests that did not fail on the service side. Rejections do not count against it."],
    ["P95 response time", "95% of requests were answered faster than this."],
    ["Incident", "A period when a service's failure rate stayed above its alert threshold."],
    ["Target", `Stage-appropriate goal for the ${T.phase.toLowerCase()} phase: core platform ${pct(T.core, 0)}, partner services ${pct(T.thirdParty, 0)}; long-term ${pct(T.longTerm, 1)}.`],
  ];
  doc.table(cols(cw, [{ label: "Term", frac: 0.26 }, { label: "Meaning" }]), glossary, { wrap: true, boldCell: (_r, ci) => ci === 0 });
  note(doc, "Test traffic (mock and sandbox endpoints) is excluded. Figures come from the monitoring SDK in the mobile app and the services' own responses.");

  return doc.finish(paintFooter);
}
