/**
 * Pull Marketplace Q4 (1 Oct 2026 – 14 Dec 2026, Africa/Kigali) and write:
 *   - executive + partner PDFs
 *   - a JSON dump of every table in the July–Sep monitoring report
 *
 * Usage (from backend/): npx tsx scripts/export-q4-report.ts
 */
import dotenv from "dotenv";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";
import pg from "pg";
import { exportExecutiveReportPdf } from "../src/services/monitorExecutiveReportPdf.js";
import { exportPartnerReportPdf } from "../src/services/monitorPartnerReportPdf.js";
import { getReportQuality, CAUSE_SQL, FAILED_SQL, TEST_SQL } from "../src/services/reportQuality.js";
import { getPartnerActivity } from "../src/services/partnerActivity.js";
import { getIncidentReport } from "../src/services/reliability.js";
import { getReportOverview, getReportRetention } from "../src/services/monitorReports.js";
import { getFunnelReport, getProjectDashboard, getProjectPerformance, getProjectProblems, getReportBehavior } from "../src/services/monitorInsights.js";
import { getReliabilityTargets } from "../src/services/reliabilityTargets.js";
import { ENDPOINT_GROUP_SQL } from "../src/services/reliability.js";

dotenv.config({ path: resolve(process.cwd(), ".env") });
dotenv.config({ path: resolve(process.cwd(), "../.env") });

const TZ = "Africa/Kigali";
const OUT = resolve(process.cwd(), "../reports/q4-2026");

/** Q4 2026 through today (14 Dec) in Kigali. Exclusive end = 15 Dec 00:00. */
const FROM = new Date("2026-09-30T22:00:00.000Z");
const TO = new Date("2026-12-14T21:59:59.999Z");
const range = { from: FROM, to: TO };

function n(v: string | number | null | undefined): number {
  return Number(v ?? 0);
}
function pct(num: number, den: number, digits = 1): number {
  return den ? Number(((num / den) * 100).toFixed(digits)) : 0;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  mkdirSync(OUT, { recursive: true });

  const proj = await pool.query<{ id: string; name: string }>(
    `SELECT id::text, name FROM projects WHERE slug = 'marketplace' LIMIT 1`
  );
  const project = proj.rows[0];
  if (!project) {
    console.error("No marketplace project");
    await pool.end();
    process.exit(1);
  }
  const id = project.id;
  const p = [id, range.from, range.to];
  const scope = `e.project_id = $1 AND e.occurred_at >= $2 AND e.occurred_at <= $3 AND NOT ${TEST_SQL}`;
  const local = (col: string) => `(${col} AT TIME ZONE '${TZ}')`;

  const [
    quality,
    activity,
    incidents,
    overview,
    funnels,
    retention,
    dashboard,
    problems,
    performance,
    behavior,
    targets,
    execPdf,
    partnerPdf,
  ] = await Promise.all([
    getReportQuality(pool, id, range),
    getPartnerActivity(pool, id, range),
    getIncidentReport(pool, id, range),
    getReportOverview(pool, id, range),
    getFunnelReport(pool, id, range),
    getReportRetention(pool, id, range),
    getProjectDashboard(pool, id, range),
    getProjectProblems(pool, id, range),
    getProjectPerformance(pool, id, range),
    getReportBehavior(pool, id, range),
    getReliabilityTargets(pool, id),
    exportExecutiveReportPdf(pool, id, project.name, range),
    exportPartnerReportPdf(pool, id, project.name, range),
  ]);

  writeFileSync(resolve(OUT, execPdf.filename), execPdf.buffer);
  writeFileSync(resolve(OUT, partnerPdf.filename), partnerPdf.buffer);

  const monthlyAll = await pool.query<{
    month: string;
    requests: string;
    ok: string;
    svc: string;
    cli: string;
    incomplete: string;
    five: string;
  }>(
    `SELECT to_char(${local("e.occurred_at")}, 'YYYY-MM') AS month,
            COUNT(*)::text AS requests,
            COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
            COUNT(*) FILTER (WHERE ${CAUSE_SQL} IN ('server','network'))::text AS svc,
            COUNT(*) FILTER (WHERE ${CAUSE_SQL} IN ('auth','client'))::text AS cli,
            COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} NOT IN ('server','network','auth','client'))::text AS incomplete,
            COUNT(*) FILTER (WHERE e.status_code >= 500)::text AS five
     FROM api_events e WHERE ${scope}
     GROUP BY 1 ORDER BY 1`,
    p
  );

  const monthlyCore = await pool.query<{
    month: string;
    requests: string;
    ok: string;
    five: string;
    incomplete: string;
    cli: string;
  }>(
    `SELECT to_char(${local("e.occurred_at")}, 'YYYY-MM') AS month,
            COUNT(*)::text AS requests,
            COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
            COUNT(*) FILTER (WHERE e.status_code >= 500)::text AS five,
            COUNT(*) FILTER (WHERE ${FAILED_SQL} AND COALESCE(e.status_code, 0) = 0)::text AS incomplete,
            COUNT(*) FILTER (WHERE ${CAUSE_SQL} IN ('auth','client'))::text AS cli
     FROM api_events e
     WHERE ${scope} AND UPPER(COALESCE(e.service, '')) = 'KORALINK'
     GROUP BY 1 ORDER BY 1`,
    p
  );

  const coreTotals = await pool.query<{
    requests: string;
    ok: string;
    five: string;
    incomplete: string;
    cli: string;
    p50: string | null;
    p95: string | null;
    p99: string | null;
  }>(
    `SELECT COUNT(*)::text AS requests,
            COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
            COUNT(*) FILTER (WHERE e.status_code >= 500)::text AS five,
            COUNT(*) FILTER (WHERE ${FAILED_SQL} AND COALESCE(e.status_code, 0) = 0)::text AS incomplete,
            COUNT(*) FILTER (WHERE ${CAUSE_SQL} IN ('auth','client'))::text AS cli,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p95,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p99
     FROM api_events e
     WHERE ${scope} AND UPPER(COALESCE(e.service, '')) = 'KORALINK'`,
    p
  );

  const hotspots = await pool.query<{
    method: string;
    path: string;
    requests: string;
    avg: string;
    p95: string;
    p99: string;
    max: string;
  }>(
    `SELECT e.http_method AS method, ${ENDPOINT_GROUP_SQL} AS path,
            COUNT(*)::text AS requests,
            AVG(e.latency_ms)::text AS avg,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p95,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p99,
            MAX(e.latency_ms)::text AS max
     FROM api_events e WHERE ${scope}
     GROUP BY 1, 2 HAVING COUNT(*) >= 5
     ORDER BY AVG(e.latency_ms) DESC NULLS LAST
     LIMIT 8`,
    p
  );

  const dump = {
    meta: {
      organization: "Rwanda ICT Chamber",
      platform: "KoraLink (koralink.org / djyh.rw)",
      application: project.name,
      period: "Q4 2026 (1 October – 14 December 2026)",
      periodNote: "Q4 is still in progress; figures are through 14 December 2026 (Africa/Kigali).",
      reportDate: "14 December 2026",
      preparedBy: "System Administrator & Infrastructure",
      days: 75,
      hours: 75 * 24,
      targets,
    },
    overview: overview.kpis,
    quality: {
      totalRequests: quality.totalRequests,
      incomplete: quality.incomplete,
      serviceAvailability: quality.serviceAvailability,
      serviceFailureRate: quality.serviceFailureRate,
      clientRejectionRate: quality.clientRejectionRate,
      testTraffic: quality.testTraffic,
      login: quality.login,
      sessionsCompletedWork: quality.sessionsCompletedWork,
      sessionsTotal: quality.sessionsTotal,
      usersTotal: quality.usersTotal,
      loginLoopSessions: quality.loginLoopSessions,
      causes: quality.causes.map((c) => ({ cause: c.cause, count: c.count, users: c.users, share: c.share })),
      byService: quality.byService,
    },
    core: coreTotals.rows[0]
      ? {
          requests: n(coreTotals.rows[0].requests),
          successful: n(coreTotals.rows[0].ok),
          fiveXx: n(coreTotals.rows[0].five),
          incomplete: n(coreTotals.rows[0].incomplete),
          clientLogin: n(coreTotals.rows[0].cli),
          successPct: pct(n(coreTotals.rows[0].ok), n(coreTotals.rows[0].requests), 1),
          p50Ms: n(coreTotals.rows[0].p50),
          p95Ms: n(coreTotals.rows[0].p95),
          p99Ms: n(coreTotals.rows[0].p99),
        }
      : null,
    monthlyAll: monthlyAll.rows.map((r) => ({
      month: r.month,
      requests: n(r.requests),
      successful: n(r.ok),
      serviceFailures: n(r.svc),
      fiveXx: n(r.five),
      incomplete: n(r.incomplete),
      clientLogin: n(r.cli),
    })),
    monthlyCore: monthlyCore.rows.map((r) => ({
      month: r.month,
      requests: n(r.requests),
      successful: n(r.ok),
      fiveXx: n(r.five),
      incomplete: n(r.incomplete),
      clientLogin: n(r.cli),
    })),
    activity,
    incidents: {
      summary: incidents.summary,
      byService: incidents.byService,
    },
    dashboard,
    problems: {
      summary: problems.summary,
      priority: problems.priority,
      errors: (problems.errors ?? []).slice(0, 8),
    },
    performance: {
      kpis: performance.kpis,
      endpoints: (performance.endpoints ?? []).slice(0, 10),
    },
    behavior: {
      screens: (behavior.screens ?? []).slice(0, 10),
      journeys: (behavior.journeys ?? []).slice(0, 8),
      sessionsSampled: behavior.sessionsSampled,
    },
    funnels,
    retention: { days: (retention.days ?? []).length },
    hotspots: hotspots.rows.map((r) => ({
      method: r.method,
      path: r.path,
      requests: n(r.requests),
      avgMs: Math.round(n(r.avg)),
      p95Ms: Math.round(n(r.p95)),
      p99Ms: Math.round(n(r.p99)),
      maxMs: Math.round(n(r.max)),
    })),
    files: { executive: execPdf.filename, partner: partnerPdf.filename },
  };

  writeFileSync(resolve(OUT, "q4-data.json"), JSON.stringify(dump, null, 2));
  console.log(JSON.stringify({ ok: true, out: OUT, files: dump.files, users: overview.kpis.users.value, requests: quality.totalRequests }, null, 2));
  await pool.end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
