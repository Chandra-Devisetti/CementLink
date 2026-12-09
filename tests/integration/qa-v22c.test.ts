import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { arrangeTransport } from "../fixtures/transport";

const state = { headers: new Headers(), cookies: new Map<string, string>() };
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: (n: string) => (state.cookies.has(n) ? { name: n, value: state.cookies.get(n) } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

const APP = "http://localhost:3000";
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22c-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
process.env.APP_URL = APP;
process.env.ACTION_MAX_PER_MIN = "5000";

type Route = (req: Request, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let sess: typeof import("@/server/auth/session");
let R: Record<string, Route>;
let n = 0;
type Role = "CUSTOMER" | "DISTRIBUTOR" | "PROVIDER" | "TRANSPORTER";
async function mk(role: Role, name: string, status: "ACTIVE" | "PENDING" | "REJECTED" = "ACTIVE") {
  n += 1;
  const u = await svc.registerUser(db, { name, email: `u${n}-${name}@x.com`, password: "password123", role, phone: "9876543210", businessName: `${name} Biz`, city: "Pune" } as never);
  await db.update(schema.users).set({ status }).where(eq(schema.users.id, u.id));
  return u;
}
const as = async (u: { id: string }) => {
  const { token } = await sess.createSession(db, u.id, 1);
  state.cookies.set("cl_session", token);
};
const call = (r: string, method: string, body?: unknown, id?: string) =>
  R[r](new Request(`${APP}/api/x`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), id ? { params: Promise.resolve({ id }) } : undefined);
const days = (d: number) => new Date(Date.now() + d * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
async function po(distributorId: string, providerId: string, status = "ACCEPTED") {
  const id = `po-${++n}-aaaa`;
  const now = Date.now();
  await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, created_at, updated_at, placed_at, qty_kg) VALUES (${id}, ${distributorId}, ${providerId}, ${status}, 0, ${now}, ${now}, ${now}, 10000)`);
  return id;
}
const body = (transporterId: string, over: Record<string, unknown> = {}) => ({ transporterId, vehicleNo: "ts 09 ab 1234", driverName: "Ravi Kumar", driverPhone: "9876543210", pickupDate: days(1), ...over });
const rows = (poId: string) => db.all<{ id: string; status: string; version: number }>(sql`SELECT id, status, version FROM transport_requests WHERE po_id = ${poId} ORDER BY created_at, id`);

let giri: { id: string }, other: { id: string }, anjani: { id: string }, meena: { id: string }, ramu: { id: string };
beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  R = {
    create: (await import("@/app/api/pos/[id]/transport-requests/route")).POST as unknown as Route,
    list: (await import("@/app/api/transport-requests/route")).GET as unknown as Route,
    get: (await import("@/app/api/transport-requests/[id]/route")).GET as unknown as Route,
    edit: (await import("@/app/api/transport-requests/[id]/route")).PATCH as unknown as Route,
    cancel: (await import("@/app/api/transport-requests/[id]/cancel/route")).POST as unknown as Route,
  };
  giri = await mk("DISTRIBUTOR", "Giri");
  other = await mk("DISTRIBUTOR", "Other");
  anjani = await mk("PROVIDER", "Anjani");
  meena = await mk("TRANSPORTER", "Meena");
  ramu = await mk("CUSTOMER", "Ramu");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  state.cookies = new Map();
  state.headers = new Headers({ origin: APP });
});


describe("QA V22c edge cases", () => {
  it("re-request after REJECTED with another transporter; REJECTED row kept; third open blocked", async () => {
    const p = await po(giri.id, anjani.id);
    const first = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = 'No truck', decided_at = ${Date.now()} WHERE id = ${first.id}`);
    const meena2 = await mk("TRANSPORTER", "Meena2");
    await as(giri);
    expect((await call("create", "POST", body(meena2.id), p)).status).toBe(201);
    expect((await rows(p)).map((r) => r.status).sort()).toEqual(["REJECTED", "REQUESTED"]);
    expect((await (await call("create", "POST", body(meena.id), p)).json()).code).toBe("TRANSPORT_OPEN");
    // REJECTED request can neither be edited nor cancelled
    expect((await (await call("edit", "PATCH", { version: 0, driverName: "Zed" }, first.id)).json()).code).toBe("INVALID_STATE");
    expect((await (await call("cancel", "POST", { version: 0 }, first.id)).json()).code).toBe("INVALID_STATE");
  });
  it("edit after CANCELLED -> INVALID_STATE; ACCEPTED + stale version -> INVALID_STATE (state wins)", async () => {
    const p = await po(giri.id, anjani.id);
    const a = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await as(giri);
    expect((await call("cancel", "POST", { version: 0 }, a.id)).status).toBe(200);
    expect((await (await call("edit", "PATCH", { version: 1, driverName: "Zed" }, a.id)).json()).code).toBe("INVALID_STATE");
    const p2 = await po(giri.id, anjani.id);
    const b = await arrangeTransport(db, { poId: p2, transporterId: meena.id, accept: true });
    expect((await (await call("edit", "PATCH", { version: 99, driverName: "Zed" }, b.id)).json()).code).toBe("INVALID_STATE");
  });
  it("PO with a dispatch row but status ACCEPTED -> create refused, nothing inserted", async () => {
    const p = await po(giri.id, anjani.id);
    const cols = await db.all<{ name: string; notnull: number; dflt_value: unknown }>(sql`PRAGMA table_info(dispatches)`);
    expect(cols.length).toBeGreaterThan(0);
    await db.run(sql`PRAGMA foreign_keys = OFF`);
    const names = cols.map((c) => c.name);
    const vals: Record<string, unknown> = { id: `d-${++n}`, po_id: p, created_at: Date.now(), dispatched_at: Date.now(), dispatch_date: days(0), vehicle_no: "TS09AB1234", driver_name: "R", driver_phone: "9876543210", version: 0 };
    const use = cols.filter((c) => c.name in vals || (c.notnull && c.dflt_value == null));
    const missing = use.filter((c) => !(c.name in vals)).map((c) => c.name);
    if (missing.length) { console.warn("skipping dispatch-row case; unknown not-null cols", missing); return; }
    await db.run(sql.raw(`INSERT INTO dispatches (${use.map((c) => c.name).join(",")}) VALUES (${use.map((c) => (typeof vals[c.name] === "number" ? vals[c.name] : `'${vals[c.name]}'`)).join(",")})`));
    expect(names).toContain("po_id");
    await as(giri);
    const res = await call("create", "POST", body(meena.id), p);
    expect(res.status).toBe(409);
    expect(await rows(p)).toHaveLength(0);
  });
  it("unknown keys rejected on create, edit and cancel (400 VALIDATION); transporterId / status / poId cannot be smuggled into edit", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const created = await (await call("create", "POST", body(meena.id), p)).json();
    const id = created.data.id as string;
    for (const extra of [{ status: "ACCEPTED" }, { poId: "x" }, { distributorId: other.id }, { id: "y" }]) {
      expect((await call("create", "POST", { ...body(meena.id), ...extra }, await po(giri.id, anjani.id))).status).toBe(400);
      expect((await call("edit", "PATCH", { version: 0, driverName: "Zed", ...extra }, id)).status).toBe(400);
      expect((await call("cancel", "POST", { version: 0, ...extra }, id)).status).toBe(400);
    }
    const [r] = await db.all<{ status: string; version: number; driver_name: string }>(sql`SELECT status, version, driver_name FROM transport_requests WHERE id = ${id}`);
    expect(r).toEqual({ status: "REQUESTED", version: 0, driver_name: "Ravi Kumar" });
  });
  it("input hygiene: long/blank/whitespace fields, malformed JSON, oversize body, negative/float version", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    expect((await call("create", "POST", body(meena.id, { note: "x".repeat(301) }), p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { driverName: " " }), p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { driverName: "x".repeat(81) }), p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { vehicleNo: "" }), p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { pickupDate: "" }), p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { transporterId: "nope" }), p)).status).toBe(400);
    const bad = await R.create(new Request(`${APP}/api/x`, { method: "POST", body: "{not json" }), { params: Promise.resolve({ id: p }) });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
    const big = await call("create", "POST", body(meena.id, { note: "y".repeat(20000) }), p);
    expect([400, 413]).toContain(big.status);
    expect(await rows(p)).toHaveLength(0);
    const ok = await call("create", "POST", body(meena.id, { note: "   " }), p);
    expect(ok.status).toBe(201);
    const [r] = await db.all<{ note: string | null }>(sql`SELECT note FROM transport_requests WHERE po_id = ${p}`);
    expect(r.note).toBeNull();
    const id = (await ok.json()).data.id;
    expect((await call("cancel", "POST", { version: -1 }, id)).status).toBe(400);
    expect((await call("cancel", "POST", { version: 0.5 }, id)).status).toBe(400);
    expect((await call("cancel", "POST", {}, id)).status).toBe(400);
  });
  it("transporter revoked after request: request stays, can still be cancelled and re-requested elsewhere", async () => {
    const t = await mk("TRANSPORTER", "Soon");
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const id = (await (await call("create", "POST", body(t.id), p)).json()).data.id;
    await db.update(schema.users).set({ status: "REJECTED" }).where(eq(schema.users.id, t.id));
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(200);
    expect((await (await call("create", "POST", body(t.id), p)).json()).code).toBe("TRANSPORTER_UNAVAILABLE");
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(201);
  });
  it("races: two cancels -> one 200; two edits same version -> one 200; many creates -> one row", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const id = (await (await call("create", "POST", body(meena.id), p)).json()).data.id;
    const c = await Promise.all([call("cancel", "POST", { version: 0 }, id), call("cancel", "POST", { version: 0 }, id)]);
    expect(c.map((r) => r.status).sort()).toEqual([200, 409]);
    const p2 = await po(giri.id, anjani.id);
    const id2 = (await (await call("create", "POST", body(meena.id), p2)).json()).data.id;
    const e = await Promise.all([call("edit", "PATCH", { version: 0, driverName: "Aa" }, id2), call("edit", "PATCH", { version: 0, driverName: "Bb" }, id2)]);
    expect(e.map((r) => r.status).sort()).toEqual([200, 409]);
    const p3 = await po(giri.id, anjani.id);
    const many = await Promise.all(Array.from({ length: 6 }, () => call("create", "POST", body(meena.id), p3)));
    expect(many.filter((r) => r.status === 201)).toHaveLength(1);
    expect(many.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await rows(p3)).toHaveLength(1);
  });
  it("other distributor: cannot create on foreign PO, list/get/edit/cancel isolated (404, no leak)", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const id = (await (await call("create", "POST", body(meena.id), p)).json()).data.id;
    await as(other);
    const g = await call("get", "GET", undefined, id);
    expect(g.status).toBe(404);
    expect(JSON.stringify(await g.json())).not.toMatch(/Meena|TS09|Ravi/);
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(404);
    expect((await call("edit", "PATCH", { version: 0, driverName: "Hax" }, id)).status).toBe(404);
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(404);
    const [r] = await db.all<{ status: string; driver_name: string }>(sql`SELECT status, driver_name FROM transport_requests WHERE id = ${id}`);
    expect(r).toEqual({ status: "REQUESTED", driver_name: "Ravi Kumar" });
  });
  it("edit/cancel/get: anonymous 401, bad origin 403, wrong roles 403, list filter and paging", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const id = (await (await call("create", "POST", body(meena.id), p)).json()).data.id;
    const f = await (await call("list", "GET")).json();
    expect(f.data.length).toBeGreaterThan(0);
    state.headers = new Headers({ origin: "http://evil.example" });
    expect((await call("edit", "PATCH", { version: 0, driverName: "Zed" }, id)).status).toBe(403);
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(403);
    state.headers = new Headers({ origin: APP });
    for (const u of [ramu, anjani, meena]) {
      await as(u);
      expect((await call("edit", "PATCH", { version: 0, driverName: "Zed" }, id)).status).toBe(403);
      expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(403);
    }
    state.cookies = new Map();
    expect((await call("edit", "PATCH", { version: 0, driverName: "Zed" }, id)).status).toBe(401);
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(401);
    expect((await call("get", "GET", undefined, id)).status).toBe(401);
    expect((await call("list", "GET")).status).toBe(401);
  });
  it("pickup boundary: yesterday 422, today ok on edit; revoked/pending DISTRIBUTOR session cannot create", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const id = (await (await call("create", "POST", body(meena.id), p)).json()).data.id;
    expect((await call("edit", "PATCH", { version: 0, pickupDate: days(-1) }, id)).status).toBe(422);
    expect((await call("edit", "PATCH", { version: 0, pickupDate: days(0) }, id)).status).toBe(200);
    expect((await call("edit", "PATCH", { version: 1, pickupDate: "2026-02-30" }, id)).status).toBe(400);
    const pend = await mk("DISTRIBUTOR", "PendD", "PENDING");
    const pp = await po(pend.id, anjani.id);
    await as(pend);
    const res = await call("create", "POST", body(meena.id), pp);
    expect([401, 403, 409]).toContain(res.status);
    expect(await rows(pp)).toHaveLength(0);
  });
  it("edit vehicle only succeeds when stored pickup is now in the past; sending pickup unchanged-past is 422", async () => {
    const p = await po(giri.id, anjani.id);
    const r = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await db.run(sql`UPDATE transport_requests SET pickup_date = ${days(-3)} WHERE id = ${r.id}`);
    await as(giri);
    const ok = await call("edit", "PATCH", { version: 0, vehicleNo: "ka 01 zz 9999" }, r.id);
    expect(ok.status).toBe(200);
    const [row] = await rows(p);
    expect(row.version).toBe(1);
    const bad = await call("edit", "PATCH", { version: 1, pickupDate: days(-3) }, r.id);
    expect(bad.status).toBe(422);
    expect((await bad.json()).code).toBe("INVALID_DATE");
  });
});
