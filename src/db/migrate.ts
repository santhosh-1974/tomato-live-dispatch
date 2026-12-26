import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { loadConfig } from "../shared/config.js";
import { createPool } from "../shared/db.js";

export async function runMigrations(
  pool: pg.Pool,
  migrationsDir: string = path.resolve(process.cwd(), "migrations"),
): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const entries = await fs.readdir(migrationsDir);
  const files = entries.filter((name) => name.endsWith(".sql")).sort();
  const applied: string[] = [];

  for (const file of files) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('tomato_live_migrations'))");
      const existing = await client.query<{ version: string }>(
        "SELECT version FROM schema_migrations WHERE version = $1",
        [file],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        await client.query("COMMIT");
        continue;
      }

      const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
      await client.query("COMMIT");
      applied.push(file);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  return applied;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);
  runMigrations(pool)
    .then(async (applied) => {
      console.log(
        applied.length > 0 ? `Applied migrations: ${applied.join(", ")}` : "No new migrations",
      );
      await pool.end();
    })
    .catch(async (err: unknown) => {
      const message = err instanceof Error ? err.message : "Migration failed";
      console.error(message);
      await pool.end();
      process.exit(1);
    });
}
