/**
 * Data for the partner review report that the executive report does not already
 * load: a monthly breakdown, usage by hour of day, and the busiest operations of
 * each service. Real traffic only (mock / sandbox / staging excluded); no user
 * identities or raw paths leave this module except the grouped path, which the
 * report turns into a plain-language operation name.
 */
import type { Pool } from "pg";
import type { DateRange } from "./monitorJourney.js";
import { CAUSE_SQL, FAILED_SQL, TEST_SQL } from "./reportQuality.js";

const TZ = "Africa/Kigali";

/** Identified people only (same as the Overview's active users), never a session id. */
const PERSON_SQL = `COALESCE(NULLIF(TRIM(e.user_id), ''), NULLIF(TRIM(e.user_email), ''))`;

/**
 * Endpoint grouping for naming operations: ids become {id}, but only segments that
 * contain a digit count as ids, so words like "getcustomertransactions" survive.
 */
const OPERATION_SQL = `regexp_replace(regexp_replace(split_part(COALESCE(NULLIF(e.endpoint, ''), '/'), '?', 1),
  '/([0-9]+|(?=[a-z-]*[0-9])[0-9a-z-]{20,})(?=/|$)', '/{id}', 'gi'), '/+$', '')`;

export type PartnerMonth = {
  /** YYYY-MM in Kigali time. */
  month: string;
  activeUsers: number;
  sessions: number;
  actions: number;
  requests: number;
  successful: number;
  serviceFailures: number;
  clientRejections: number;
};

export type PartnerHour = { hour: number; requests: number; incomplete: number };

export type PartnerWeek = {
  /** Monday of the week, YYYY-MM-DD (Kigali). */
  week: string;
  activeUsers: number;
  requests: number;
  successful: number;
  serviceFailures: number;
};

export type PartnerOperation = {
  service: string;
  method: string;
  /** Grouped path ({id} placeholders); used only to name the operation. */
  path: string;
  requests: number;
  successful: number;
  serviceFailures: number;
  clientRejections: number;
  p95Ms: number | null;
  users: number;
};

export type PartnerActivity = {
  months: PartnerMonth[];
  weeks: PartnerWeek[];
  hours: PartnerHour[];
  operations: PartnerOperation[];
  /** Login attempts and how many succeeded. */
  logins: { attempts: number; succeeded: number; users: number };
};

/** Top operations kept per service. */
export const OPERATIONS_PER_SERVICE = 6;

export async function getPartnerActivity(pool: Pool, projectId: string, range: DateRange): Promise<PartnerActivity> {
  const p = [projectId, range.from, range.to];
  const scope = `e.project_id = $1 AND e.occurred_at >= $2 AND e.occurred_at <= $3 AND NOT ${TEST_SQL}`;
  const local = (col: string) => `(${col} AT TIME ZONE '${TZ}')`;
  const [apiMonths, sessionMonths, actionMonths, weeks, hours, ops, logins] = await Promise.all([
    pool.query<{ month: string; requests: string; ok: string; svc: string; cli: string; users: string }>(
      `SELECT to_char(${local("e.occurred_at")}, 'YYYY-MM') AS month,
              COUNT(*)::text AS requests,
              COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
              COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} IN ('server', 'network'))::text AS svc,
              COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} IN ('auth', 'client'))::text AS cli,
              COUNT(DISTINCT ${PERSON_SQL})::text AS users
       FROM api_events e WHERE ${scope} GROUP BY 1`,
      p
    ),
    pool.query<{ month: string; sessions: string; users: string }>(
      `SELECT to_char(${local("started_at")}, 'YYYY-MM') AS month, COUNT(*)::text AS sessions,
              COUNT(DISTINCT COALESCE(NULLIF(TRIM(user_id), ''), NULLIF(TRIM(user_email), '')))::text AS users
       FROM user_sessions WHERE project_id = $1 AND started_at >= $2 AND started_at <= $3 GROUP BY 1`,
      p
    ),
    pool.query<{ month: string; n: string }>(
      `SELECT to_char(${local("occurred_at")}, 'YYYY-MM') AS month, COUNT(*)::text AS n
       FROM session_actions WHERE project_id = $1 AND occurred_at >= $2 AND occurred_at <= $3 GROUP BY 1`,
      p
    ),
    pool.query<{ week: string; requests: string; ok: string; svc: string; users: string }>(
      `SELECT to_char(date_trunc('week', ${local("e.occurred_at")}), 'YYYY-MM-DD') AS week,
              COUNT(*)::text AS requests,
              COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
              COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} IN ('server', 'network'))::text AS svc,
              COUNT(DISTINCT ${PERSON_SQL})::text AS users
       FROM api_events e WHERE ${scope} GROUP BY 1 ORDER BY 1`,
      p
    ),
    pool.query<{ hour: number; requests: string; incomplete: string }>(
      `SELECT EXTRACT(HOUR FROM ${local("e.occurred_at")})::int AS hour, COUNT(*)::text AS requests,
              COUNT(*) FILTER (WHERE ${FAILED_SQL})::text AS incomplete
       FROM api_events e WHERE ${scope} GROUP BY 1`,
      p
    ),
    pool.query<{ service: string; method: string; path: string; requests: string; ok: string; svc: string; cli: string; p95: string | null; users: string }>(
      `SELECT * FROM (
         SELECT e.service, UPPER(COALESCE(e.http_method, '')) AS method, ${OPERATION_SQL} AS path,
                COUNT(*)::text AS requests,
                COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
                COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} IN ('server', 'network'))::text AS svc,
                COUNT(*) FILTER (WHERE ${FAILED_SQL} AND ${CAUSE_SQL} IN ('auth', 'client'))::text AS cli,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY e.latency_ms)::text AS p95,
                COUNT(DISTINCT ${PERSON_SQL})::text AS users,
                ROW_NUMBER() OVER (PARTITION BY e.service ORDER BY COUNT(*) DESC) AS rn
         FROM api_events e WHERE ${scope} GROUP BY 1, 2, 3
       ) x WHERE rn <= ${OPERATIONS_PER_SERVICE} ORDER BY service, rn`,
      p
    ),
    pool.query<{ attempts: string; ok: string; users: string }>(
      `SELECT COUNT(*)::text AS attempts, COUNT(*) FILTER (WHERE NOT ${FAILED_SQL})::text AS ok,
              COUNT(DISTINCT ${PERSON_SQL})::text AS users
       FROM api_events e
       WHERE ${scope} AND UPPER(COALESCE(e.http_method, '')) = 'POST'
         AND e.endpoint ~* '(^|/)(login|signin|sign-in)(/|$|\\?)'`,
      p
    ),
  ]);

  const monthKeys = new Set([...apiMonths.rows, ...sessionMonths.rows, ...actionMonths.rows].map((r) => r.month));
  const months = [...monthKeys].sort().map((month) => {
    const a = apiMonths.rows.find((r) => r.month === month);
    const s = sessionMonths.rows.find((r) => r.month === month);
    return {
      month,
      // People seen in sessions that month, or calling the API when no sessions were recorded.
      activeUsers: Math.max(Number(s?.users ?? 0), Number(a?.users ?? 0)),
      sessions: Number(s?.sessions ?? 0),
      actions: Number(actionMonths.rows.find((r) => r.month === month)?.n ?? 0),
      requests: Number(a?.requests ?? 0),
      successful: Number(a?.ok ?? 0),
      serviceFailures: Number(a?.svc ?? 0),
      clientRejections: Number(a?.cli ?? 0),
    };
  });

  return {
    months,
    weeks: weeks.rows.map((w) => ({
      week: w.week,
      activeUsers: Number(w.users),
      requests: Number(w.requests),
      successful: Number(w.ok),
      serviceFailures: Number(w.svc),
    })),
    hours: Array.from({ length: 24 }, (_, hour) => {
      const r = hours.rows.find((x) => Number(x.hour) === hour);
      return { hour, requests: Number(r?.requests ?? 0), incomplete: Number(r?.incomplete ?? 0) };
    }),
    operations: ops.rows.map((o) => ({
      service: o.service,
      method: o.method,
      path: o.path || "/",
      requests: Number(o.requests),
      successful: Number(o.ok),
      serviceFailures: Number(o.svc),
      clientRejections: Number(o.cli),
      p95Ms: o.p95 == null ? null : Math.round(Number(o.p95)),
      users: Number(o.users),
    })),
    logins: {
      attempts: Number(logins.rows[0]?.attempts ?? 0),
      succeeded: Number(logins.rows[0]?.ok ?? 0),
      users: Number(logins.rows[0]?.users ?? 0),
    },
  };
}
