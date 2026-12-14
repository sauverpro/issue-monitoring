/**
 * Rebuild current-quarter executive + partner PDFs for every project and store them.
 * The API also does this ~8s after listen (every deploy / PM2 reload).
 *
 * Usage (from backend/): npm run reports:generate-quarter
 */
import dotenv from "dotenv";
import { resolve } from "path";
import pg from "pg";
import { generateQuarterReportsForAllProjects, quarterPeriodKey } from "../src/services/generatedReports.js";

dotenv.config({ path: resolve(process.cwd(), ".env") });
dotenv.config({ path: resolve(process.cwd(), "../.env") });

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const n = await generateQuarterReportsForAllProjects(pool);
    console.log(`Stored current-quarter PDFs for ${n} project(s) (${quarterPeriodKey()})`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
