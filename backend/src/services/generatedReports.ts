/**
 * Current-quarter executive + partner PDFs, rebuilt when the API process starts
 * (every deploy / PM2 reload) and stored for download from Reports.
 */
import type { Pool } from "pg";
import { exportExecutiveReportPdf } from "./monitorExecutiveReportPdf.js";
import { exportPartnerReportPdf } from "./monitorPartnerReportPdf.js";
import { currentQuarterRange, quarterPeriodKey } from "./reportSchedules.js";

export { quarterPeriodKey, currentQuarterRange };

export const GENERATED_KINDS = ["executive", "partner"] as const;
export type GeneratedKind = (typeof GENERATED_KINDS)[number];

export type GeneratedReportMeta = {
  kind: GeneratedKind;
  periodKey: string;
  from: string;
  to: string;
  filename: string;
  generatedAt: string;
  bytes: number;
};

async function savePdf(
  pool: Pool,
  projectId: string,
  kind: GeneratedKind,
  periodKey: string,
  range: { from: Date; to: Date },
  filename: string,
  buffer: Buffer
): Promise<void> {
  await pool.query(
    `INSERT INTO generated_reports (project_id, kind, period_key, range_from, range_to, filename, pdf, generated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (project_id, kind, period_key) DO UPDATE SET
       range_from = EXCLUDED.range_from,
       range_to = EXCLUDED.range_to,
       filename = EXCLUDED.filename,
       pdf = EXCLUDED.pdf,
       generated_at = now()`,
    [projectId, kind, periodKey, range.from, range.to, filename, buffer]
  );
}

export async function generateQuarterReportsForProject(
  pool: Pool,
  projectId: string,
  projectName: string,
  now = new Date()
): Promise<GeneratedReportMeta[]> {
  const range = currentQuarterRange(now);
  const periodKey = quarterPeriodKey(now);
  const slug =
    projectName.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
  const [exec, partner] = await Promise.all([
    exportExecutiveReportPdf(pool, projectId, projectName, range),
    exportPartnerReportPdf(pool, projectId, projectName, range),
  ]);
  const execName = `monitor-executive-report-${slug}-${periodKey}.pdf`;
  const partnerName = `partner-review-report-${slug}-${periodKey}.pdf`;
  await savePdf(pool, projectId, "executive", periodKey, range, execName, exec.buffer);
  await savePdf(pool, projectId, "partner", periodKey, range, partnerName, partner.buffer);
  return [
    {
      kind: "executive",
      periodKey,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      filename: execName,
      generatedAt: now.toISOString(),
      bytes: exec.buffer.length,
    },
    {
      kind: "partner",
      periodKey,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      filename: partnerName,
      generatedAt: now.toISOString(),
      bytes: partner.buffer.length,
    },
  ];
}

/** Rebuild the current-quarter pack for every project. Failures are logged, not thrown. */
export async function generateQuarterReportsForAllProjects(pool: Pool, now = new Date()): Promise<number> {
  const periodKey = quarterPeriodKey(now);
  const projects = await pool.query<{ id: string; name: string }>(
    `SELECT p.id::text, p.name
     FROM projects p
     JOIN organizations o ON o.id = p.organization_id AND o.suspended_at IS NULL
     ORDER BY p.name`
  );
  let ok = 0;
  for (const p of projects.rows) {
    try {
      await generateQuarterReportsForProject(pool, p.id, p.name, now);
      ok += 1;
      console.log(`[generated-reports] ${p.name} ${periodKey} executive + partner PDFs stored`);
    } catch (err) {
      console.error(`[generated-reports] ${p.name} failed`, err instanceof Error ? err.message : err);
    }
  }
  return ok;
}

export function startQuarterReportGenerator(pool: Pool): void {
  setTimeout(() => {
    generateQuarterReportsForAllProjects(pool).catch((err) =>
      console.error("[generated-reports] boot generate failed", err)
    );
  }, 8_000);
}

function isUndefinedTable(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "42P01";
}

export async function listGeneratedReports(
  pool: Pool,
  projectId: string,
  periodKey?: string
): Promise<{ periodKey: string; reports: GeneratedReportMeta[] }> {
  const key = periodKey ?? quarterPeriodKey();
  try {
    const q = await pool.query<{
      kind: GeneratedKind;
      period_key: string;
      range_from: Date;
      range_to: Date;
      filename: string;
      generated_at: Date;
      bytes: string;
    }>(
      `SELECT kind, period_key, range_from, range_to, filename, generated_at, length(pdf)::text AS bytes
       FROM generated_reports
       WHERE project_id = $1 AND period_key = $2
       ORDER BY kind`,
      [projectId, key]
    );
    return {
      periodKey: key,
      reports: q.rows.map((r) => ({
        kind: r.kind,
        periodKey: r.period_key,
        from: r.range_from.toISOString(),
        to: r.range_to.toISOString(),
        filename: r.filename,
        generatedAt: r.generated_at.toISOString(),
        bytes: Number(r.bytes),
      })),
    };
  } catch (err) {
    if (isUndefinedTable(err)) return { periodKey: key, reports: [] };
    throw err;
  }
}

export async function getGeneratedPdf(
  pool: Pool,
  projectId: string,
  kind: GeneratedKind,
  periodKey?: string
): Promise<{ filename: string; buffer: Buffer } | null> {
  const key = periodKey ?? quarterPeriodKey();
  try {
    const q = await pool.query<{ filename: string; pdf: Buffer }>(
      `SELECT filename, pdf FROM generated_reports WHERE project_id = $1 AND kind = $2 AND period_key = $3`,
      [projectId, kind, key]
    );
    const row = q.rows[0];
    if (!row) return null;
    return { filename: row.filename, buffer: row.pdf };
  } catch (err) {
    if (isUndefinedTable(err)) return null;
    throw err;
  }
}
