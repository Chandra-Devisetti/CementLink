import "dotenv/config";
import { migrate } from "drizzle-orm/libsql/migrator";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "../src/server/db/client";
import { fail, readScriptEnv } from "./env";

/** Table rebuilds (0007 users) run with foreign keys off, so verify nothing dangles afterwards. */
export async function assertForeignKeysOk(db: Db): Promise<void> {
  const rows = await db.all<{ table: string; rowid: number | null; parent: string }>(sql`PRAGMA foreign_key_check`);
  if (rows.length === 0) return;
  const sample = rows.slice(0, 5).map((r) => `${r.table}(rowid ${r.rowid}) -> ${r.parent}`).join("; ");
  throw new Error(`foreign_key_check failed: ${rows.length} violation(s): ${sample}. The migration is already committed; repair the rows manually or restore from backup.`);
}

export async function runMigrations(url: string, token?: string) {
  const db = createDb(url, token);
  await migrate(db, { migrationsFolder: "./drizzle" });
  await assertForeignKeysOk(db);
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  try {
    const env = readScriptEnv();
    runMigrations(env.DATABASE_URL, env.DATABASE_AUTH_TOKEN)
      .then(() => console.log("migrated"))
      .catch(fail);
  } catch (e) {
    fail(e);
  }
}
