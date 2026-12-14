import dotenv from "dotenv";
import { resolve } from "path";
import pg from "pg";

dotenv.config({ path: resolve(process.cwd(), ".env") });
dotenv.config({ path: resolve(process.cwd(), "../.env") });

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const proj = await pool.query(`SELECT id::text FROM projects WHERE slug = 'marketplace' LIMIT 1`);
  const id = proj.rows[0]?.id;
  const span = await pool.query(
    `SELECT MIN(occurred_at) AS min_at, MAX(occurred_at) AS max_at, COUNT(*)::text AS n
     FROM api_events WHERE project_id = $1`,
    [id]
  );
  const months = await pool.query(
    `SELECT to_char(occurred_at AT TIME ZONE 'Africa/Kigali', 'YYYY-MM') AS month,
            COUNT(*)::text AS n,
            COUNT(*) FILTER (WHERE COALESCE(endpoint, request_url, '') ~* '(mock|sandbox|staging)')::text AS test
     FROM api_events WHERE project_id = $1
     GROUP BY 1 ORDER BY 1`,
    [id]
  );
  const q4 = await pool.query(
    `SELECT COUNT(*)::text AS n,
            COUNT(*) FILTER (WHERE occurred_at >= '2026-09-30T22:00:00Z' AND occurred_at <= '2026-12-14T22:00:00Z')::text AS q4,
            COUNT(*) FILTER (WHERE occurred_at >= '2026-06-30T22:00:00Z' AND occurred_at <= '2026-09-30T22:00:00Z')::text AS q3
     FROM api_events WHERE project_id = $1`,
    [id]
  );
  const sessions = await pool.query(
    `SELECT COUNT(*)::text AS n,
            COUNT(*) FILTER (WHERE started_at >= '2026-09-30T22:00:00Z')::text AS q4
     FROM user_sessions WHERE project_id = $1`,
    [id]
  );
  console.log(JSON.stringify({ span: span.rows[0], months: months.rows, q: q4.rows[0], sessions: sessions.rows[0] }, null, 2));
  await pool.end();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
