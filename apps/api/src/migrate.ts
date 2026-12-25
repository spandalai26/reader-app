import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createPool } from "./db.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../migrations");

async function main() {
  const pool = createPool();
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const appliedRes = await pool.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations",
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    for (const filename of files) {
      if (applied.has(filename)) {
        continue;
      }

      // Bootstrap detection: if 0001_init.sql was already applied by docker-entrypoint-initdb.d
      // before schema_migrations existed, record it without re-running non-idempotent DDL.
      if (filename === "0001_init.sql") {
        const usersExists = await pool.query<{ exists: boolean }>(
          "SELECT to_regclass('public.users') IS NOT NULL AS exists",
        );
        if (usersExists.rows[0]?.exists) {
          await pool.query(
            "INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
            [filename],
          );
          console.log(`Recorded already-initialized migration: ${filename}`);
          continue;
        }
      }

      const sql = readFileSync(resolve(MIGRATIONS_DIR, filename), "utf8");
      await pool.query(sql);
      await pool.query(
        "INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
        [filename],
      );
      console.log(`Applied migration: ${filename}`);
    }

    console.log("Database migrations are up to date.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exitCode = 1;
});
