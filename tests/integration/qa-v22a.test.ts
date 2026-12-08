import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/server/db/client";
import { runMigrations } from "../../scripts/migrate";

let dir: string;
let db: Db;
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "cl-qa-v22a-"));
  await runMigrations(`file:${path.join(dir, "t.db")}`); // the real script entry on a fresh DB
  db = createDb(`file:${path.join(dir, "t.db")}`);
  for (const [id, role] of [["d", "DISTRIBUTOR"], ["t", "TRANSPORTER"], ["p", "PROVIDER"]])
    await db.run(sql`INSERT INTO users (id, email, password_hash, role, status, name, created_at) VALUES (${id}, ${id + "@x.com"}, 'x', ${role}, 'ACTIVE', ${id}, 1)`);
  await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, rate_per_tonne_paise, total_paise, qty_kg, created_at, updated_at)
    VALUES ('po', 'd', 'p', 'ACCEPTED', 0, 1000, 1000, 1000, 1, 1)`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ins = (o: { vehicle?: string; driver?: string; phone?: string; pickup?: string; note?: string | null; status?: string }) =>
  db.run(sql`INSERT INTO transport_requests (id, po_id, distributor_id, transporter_id, status, vehicle_no, driver_name, driver_phone, pickup_date, note, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, 'po', 'd', 't', ${o.status ?? "CANCELLED"}, ${o.vehicle ?? "TS09AB1234"}, ${o.driver ?? "Ravi"}, ${o.phone ?? "9876543210"}, ${o.pickup ?? "2026-01-02"}, ${o.note ?? null}, 1, 1)`);
const bad = async (p: Promise<unknown>) => expect(await p.then(() => "ok", () => "fail")).toBe("fail");

describe("QA V22a transport_requests CHECK constraints (fresh DB via runMigrations)", () => {
  it("accepts a valid row", async () => { await ins({}); });
  it("rejects bad vehicle numbers", async () => {
    for (const v of ["AB1", "ts09ab1234", "TS 09 AB 1234", "TS09AB1234567", ""]) await bad(ins({ vehicle: v }));
  });
  it("rejects bad phones", async () => {
    for (const p of ["1234567890", "98765432", "98765432100", "98765abcde", ""]) await bad(ins({ phone: p }));
  });
  it("rejects bad driver, pickup, note and status", async () => {
    await bad(ins({ driver: " a " }));
    await bad(ins({ driver: "x".repeat(81) }));
    await bad(ins({ pickup: "02-01-2026" }));
    await bad(ins({ note: "n".repeat(301) }));
    await bad(ins({ status: "DISPATCHED" }));
    await ins({ note: "n".repeat(300) });
  });
  it("dispatches.transport_request_id column exists and is nullable", async () => {
    const c = (await db.all<{ name: string; notnull: number }>(sql`PRAGMA table_info(dispatches)`)).find((x) => x.name === "transport_request_id");
    expect(c?.notnull).toBe(0);
  });
  it("all expected indexes exist and fk_check is clean", async () => {
    const names = (await db.all<{ name: string }>(sql`PRAGMA index_list(transport_requests)`)).map((i) => i.name);
    for (const n of ["transport_requests_po_open_uq", "transport_requests_po_idx", "transport_requests_transporter_idx", "transport_requests_distributor_idx"]) expect(names).toContain(n);
    expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });
});
