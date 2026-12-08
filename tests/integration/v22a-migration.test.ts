import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/server/db/client";
import { assertForeignKeysOk } from "../../scripts/migrate";
import { DEMO_USERS, seedDemo } from "../../scripts/seed";

const DRIZZLE = path.resolve(import.meta.dirname, "../../drizzle");
let dir: string;
let db: Db;
const before: Record<string, number> = {};
const TABLES = ["users", "links", "sessions", "dispatches"];
const count = async (t: string) => Number((await db.all<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${t}`)))[0].n);
const userId = async (email: string) => (await db.all<{ id: string }>(sql`SELECT id FROM users WHERE email = ${email}`))[0].id;

/** A drizzle folder holding migrations 0000..0006 only (the pre-V22 production schema). */
function folderUpTo0006(root: string): string {
  const out = path.join(root, "drizzle-0006");
  mkdirSync(path.join(out, "meta"), { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(DRIZZLE, "meta/_journal.json"), "utf8"));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 6);
  writeFileSync(path.join(out, "meta/_journal.json"), JSON.stringify(journal));
  for (const e of journal.entries) cpSync(path.join(DRIZZLE, `${e.tag}.sql`), path.join(out, `${e.tag}.sql`));
  return out;
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "cl-v22a-"));
  db = createDb(`file:${path.join(dir, "t.db")}`);
  await migrate(db, { migrationsFolder: folderUpTo0006(dir) });
  await seedDemo(db, "Passw0rd!x", Date.now(), DEMO_USERS.filter((u) => u.role !== "TRANSPORTER")); // the 0006 schema has no TRANSPORTER role
  const giri = await userId("giri@example.com");
  const anjani = await userId("anjani@example.com");
  await db.run(sql`INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s1', ${giri}, 'h1', 9999999999999, 1)`);
  await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, rate_per_tonne_paise, total_paise, qty_kg, created_at, updated_at)
    VALUES ('po1', ${giri}, ${anjani}, 'DISPATCHED', 0, 1000, 1000, 1000, 1, 1)`);
  await db.run(sql`INSERT INTO dispatches (id, po_id, provider_id, distributor_id, dispatch_date, vehicle_no, driver_phone, created_at)
    VALUES ('d1', 'po1', ${anjani}, ${giri}, '2026-01-01', 'TS09AB1234', '9876543210', 1)`);
  for (const t of TABLES) before[t] = await count(t);
  await migrate(db, { migrationsFolder: DRIZZLE }); // 0007 on top of a populated 0006 DB
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Drizzle wraps driver errors ("Failed query"), so match against the whole cause chain. */
async function violates(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: Error & { cause?: Error }) => x);
  expect(e, "expected the statement to fail").not.toBeNull();
  expect(`${e?.message} ${e?.cause?.message ?? ""}`).toMatch(re);
}

const addUser = (id: string, role: string, email = `${id}@x.com`) =>
  db.run(sql`INSERT INTO users (id, email, password_hash, role, status, name, created_at) VALUES (${id}, ${email}, 'x', ${role}, 'ACTIVE', ${id}, 1)`);
const addTr = (id: string, status: string, transporter: string, distributor: string, reason: string | null = null) =>
  db.run(sql`INSERT INTO transport_requests (id, po_id, distributor_id, transporter_id, status, reject_reason, vehicle_no, driver_name, driver_phone, pickup_date, created_at, updated_at)
    VALUES (${id}, 'po1', ${distributor}, ${transporter}, ${status}, ${reason}, 'TS09AB1234', 'Ravi', '9876543210', '2026-01-02', 1, 1)`);

describe("V22a migration 0007 on a populated 0006 database", () => {
  it("keeps row counts and sessions, and leaves foreign_key_check empty", async () => {
    for (const t of TABLES) expect(await count(t)).toBe(before[t]);
    expect(await db.all(sql`SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = 's1'`)).toHaveLength(1);
    expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    await expect(assertForeignKeysOk(db)).resolves.toBeUndefined();
  });

  it("rebuilt users keeps column order, NOT NULLs and the unique email index", async () => {
    const cols = await db.all<{ name: string; notnull: number }>(sql`PRAGMA table_info(users)`);
    expect(cols.map((c) => c.name)).toEqual(["id", "email", "password_hash", "role", "status", "name", "business_name", "phone", "city", "created_at"]);
    expect(cols.filter((c) => c.notnull === 1).map((c) => c.name)).toEqual(["id", "email", "password_hash", "role", "status", "name", "created_at"]);
    const idx = await db.all<{ name: string; unique: number }>(sql`PRAGMA index_list(users)`);
    expect(idx.find((i) => i.name === "users_email_unique")?.unique).toBe(1);
    await addUser("dup1", "CUSTOMER", "dup@x.com");
    await violates(addUser("dup2", "CUSTOMER", "dup@x.com"), /UNIQUE|constraint/i);
  });

  it("allows TRANSPORTER, rejects an unknown role (CHECK)", async () => {
    await addUser("tr1", "TRANSPORTER");
    await violates(addUser("bad1", "BOGUS"), /CHECK|constraint/i);
  });

  it("allows one open request per PO; REJECTED then a new REQUESTED is fine", async () => {
    await addUser("tr2", "TRANSPORTER");
    const giri = await userId("giri@example.com");
    await addTr("r1", "REQUESTED", "tr1", giri);
    await violates(addTr("r2", "REQUESTED", "tr2", giri), /UNIQUE|constraint/i);
    await violates(addTr("r3", "ACCEPTED", "tr2", giri), /UNIQUE|constraint/i);
    await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = 'busy' WHERE id = 'r1'`);
    await addTr("r4", "REQUESTED", "tr2", giri);
    await violates(addTr("r5", "REJECTED", "tr1", giri), /CHECK|constraint/i); // REJECTED needs a reason
    await violates(addTr("r6", "CANCELLED", "tr1", "tr1"), /CHECK|constraint/i); // transporter = distributor
  });

  it("keeps the legacy dispatch (NULL transport_request_id) and enforces the FK on a linked one", async () => {
    const [d] = await db.all<{ transport_request_id: string | null }>(sql`SELECT transport_request_id FROM dispatches WHERE id = 'd1'`);
    expect(d.transport_request_id).toBeNull();
    await db.run(sql`UPDATE dispatches SET transport_request_id = 'r4' WHERE id = 'd1'`);
    await violates(db.run(sql`UPDATE dispatches SET transport_request_id = 'nope' WHERE id = 'd1'`), /FOREIGN KEY/i);
  });

  it("allows one dispatch per transport request and many legacy NULL ones", async () => {
    const [d] = await db.all<{ provider_id: string; distributor_id: string }>(sql`SELECT provider_id, distributor_id FROM dispatches WHERE id = 'd1'`);
    const mkPo = (id: string) =>
      db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, rate_per_tonne_paise, total_paise, qty_kg, created_at, updated_at)
        VALUES (${id}, ${d.distributor_id}, ${d.provider_id}, 'DISPATCHED', 0, 1000, 1000, 1000, 1, 1)`);
    const mkDispatch = (id: string, po: string, tr: string | null) =>
      db.run(sql`INSERT INTO dispatches (id, po_id, provider_id, distributor_id, dispatch_date, transport_request_id, created_at)
        VALUES (${id}, ${po}, ${d.provider_id}, ${d.distributor_id}, '2026-01-01', ${tr}, 1)`);
    await mkPo("po2");
    await mkPo("po3");
    await mkDispatch("d2", "po2", null);
    await mkDispatch("d3", "po3", null); // second legacy NULL is fine
    await db.run(sql`UPDATE dispatches SET transport_request_id = NULL WHERE id = 'd1'`);
    await db.run(sql`UPDATE dispatches SET transport_request_id = 'r4' WHERE id = 'd2'`);
    await violates(db.run(sql`UPDATE dispatches SET transport_request_id = 'r4' WHERE id = 'd3'`), /UNIQUE|constraint/i);
  });

  it("assertForeignKeysOk throws when a dangling reference exists", async () => {
    await db.run(sql`PRAGMA foreign_keys = OFF`);
    await db.run(sql`INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('orphan', 'missing-user', 'h2', 1, 1)`);
    await expect(assertForeignKeysOk(db)).rejects.toThrow(/foreign_key_check failed.*already committed/);
    await db.run(sql`DELETE FROM sessions WHERE id = 'orphan'`);
    await db.run(sql`PRAGMA foreign_keys = ON`);
    await expect(assertForeignKeysOk(db)).resolves.toBeUndefined();
  });
});
