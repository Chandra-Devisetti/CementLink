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
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22d-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
process.env.APP_URL = APP;
process.env.ACTION_MAX_PER_MIN = "5000";

type Route = (req: Request, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let sess: typeof import("@/server/auth/session");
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
async function po(distributorId: string, providerId: string, status = "ACCEPTED") {
  const id = `po-${++n}-aaaa`;
  const now = Date.now();
  await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, created_at, updated_at, placed_at, qty_kg) VALUES (${id}, ${distributorId}, ${providerId}, ${status}, 0, ${now}, ${now}, ${now}, 10000)`);
  return id;
}


let giri: { id: string }, anjani: { id: string }, meena: { id: string }, ramu: { id: string };
let tList: Route, tGet: Route, accept: Route, reject: Route;
beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  tList = (await import("@/app/api/transport-requests/route")).GET as unknown as Route;
  tGet = (await import("@/app/api/transport-requests/[id]/route")).GET as unknown as Route;
  accept = (await import("@/app/api/transport-requests/[id]/accept/route")).POST as unknown as Route;
  reject = (await import("@/app/api/transport-requests/[id]/reject/route")).POST as unknown as Route;
  giri = await mk("DISTRIBUTOR", "Giri");
  anjani = await mk("PROVIDER", "Anjani");
  meena = await mk("TRANSPORTER", "Meena");
  ramu = await mk("CUSTOMER", "Ramu");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  state.cookies = new Map();
  state.headers = new Headers({ origin: APP });
});

const callR = (r: Route, method: string, body?: unknown, id?: string, qs = "") =>
  r(new Request(`${APP}/api/x${qs}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), id ? { params: Promise.resolve({ id }) } : undefined);
const one = async (id: string) => (await db.all<{ status: string; version: number; reject_reason: string | null; decided_at: number | null }>(sql`SELECT status, version, reject_reason, decided_at FROM transport_requests WHERE id = ${id}`))[0];
async function withItem(poId: string, distributorId: string, customerId: string) {
  const now = Date.now();
  const oid = `o-${++n}-aaaa`;
  await db.run(sql`INSERT INTO orders (id, customer_id, distributor_id, qty_kg, address, city, pincode, needed_by, status, created_at, updated_at) VALUES (${oid}, ${customerId}, ${distributorId}, 10000, '12 Lake Rd', 'Pune', '411001', '2099-01-05', 'POS_PLACED', ${now}, ${now})`);
  await db.run(sql`INSERT INTO po_items (id, po_id, order_id, distributor_id, qty_kg, created_at) VALUES (${`i-${++n}`}, ${poId}, ${oid}, ${distributorId}, 10000, ${now})`);
}
async function fresh(accepted = false, poStatus = "ACCEPTED") {
  const p = await po(giri.id, anjani.id, poStatus);
  await withItem(p, giri.id, ramu.id);
  const t = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: accepted });
  return { p, id: t.id };
}


describe("QA V22d edge cases", () => {
  it("suspended/revoked transporter cannot accept or reject (row untouched), but 404 vs 409 stays sane", async () => {
    const t = await mk("TRANSPORTER", "Susp");
    const p = await po(giri.id, anjani.id);
    const r = await arrangeTransport(db, { poId: p, transporterId: t.id, accept: false });
    await as(t);
    await db.update(schema.users).set({ status: "REJECTED" }).where(eq(schema.users.id, t.id));
    const a = await callR(accept, "POST", { version: 0 }, r.id);
    const b = await callR(reject, "POST", { version: 0, reason: "no" }, r.id);
    expect([401, 403, 409]).toContain(a.status);
    expect([401, 403, 409]).toContain(b.status);
    expect((await one(r.id)).status).toBe("REQUESTED");
  });
  it("actor deactivated mid-flight (session valid, user PENDING) -> service refuses", async () => {
    const t = await mk("TRANSPORTER", "Pend");
    const p = await po(giri.id, anjani.id);
    const r = await arrangeTransport(db, { poId: p, transporterId: t.id, accept: false });
    await as(t);
    await db.update(schema.users).set({ status: "PENDING" }).where(eq(schema.users.id, t.id));
    expect((await callR(accept, "POST", { version: 0 }, r.id)).status).not.toBe(200);
    expect((await one(r.id)).status).toBe("REQUESTED");
  });
  it("PO moved to DISPATCHED/REJECTED after request -> accept/reject refused 409", async () => {
    await as(meena);
    for (const s of ["DISPATCHED", "REJECTED", "INVOICED", "PAID"]) {
      const p = await po(giri.id, anjani.id, s);
      const r = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
      expect((await callR(accept, "POST", { version: 0 }, r.id)).status).toBe(409);
      expect((await callR(reject, "POST", { version: 0, reason: "no" }, r.id)).status).toBe(409);
      expect((await one(r.id)).status).toBe("REQUESTED");
    }
  });
  it("reject boundary: 1 and 300 chars ok; 301 rejected; unicode and HTML stored verbatim as text", async () => {
    await as(meena);
    for (const reason of ["x", "y".repeat(300), "<script>alert(1)</script> \u0939\u093f\u0902\u0926\u0940"]) {
      const { id } = await fresh();
      const res = await callR(reject, "POST", { version: 0, reason }, id);
      expect(res.status).toBe(200);
      expect((await one(id)).reject_reason).toBe(reason);
    }
    const { id } = await fresh();
    expect((await callR(reject, "POST", { version: 0, reason: "z".repeat(301) }, id)).status).toBe(400);
  });
  it("body injection: status/transporterId/poId/decidedAt keys rejected, row unchanged", async () => {
    const { id } = await fresh();
    await as(meena);
    for (const extra of [{ status: "ACCEPTED" }, { transporterId: giri.id }, { poId: "x" }, { decidedAt: 1 }]) {
      expect((await callR(accept, "POST", { version: 0, ...extra }, id)).status).toBe(400);
      expect((await callR(reject, "POST", { version: 0, reason: "no", ...extra }, id)).status).toBe(400);
    }
    expect(await one(id)).toMatchObject({ status: "REQUESTED", version: 0 });
  });
  it("malformed / huge / non-JSON bodies -> 400, no row change", async () => {
    const { id } = await fresh();
    await as(meena);
    for (const raw of ["{", "null", "[]", "x".repeat(20000)]) {
      const res = await accept(new Request(`${APP}/api/x`, { method: "POST", body: raw }), { params: Promise.resolve({ id }) });
      expect([400, 413]).toContain(res.status);
    }
    expect((await one(id)).status).toBe("REQUESTED");
  });
  it("many-way race: 8 parallel accepts -> exactly one 200, version 1", async () => {
    const { id } = await fresh();
    await as(meena);
    const rs = await Promise.all(Array.from({ length: 8 }, () => callR(accept, "POST", { version: 0 }, id)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(7);
    expect((await one(id)).version).toBe(1);
  });
  it("decision after reject then re-request: old rejected row stays final, new row decidable", async () => {
    const { p, id } = await fresh();
    await as(meena);
    expect((await callR(reject, "POST", { version: 0, reason: "busy" }, id)).status).toBe(200);
    const again = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    expect((await callR(accept, "POST", { version: 0 }, id)).status).toBe(409);
    expect((await callR(accept, "POST", { version: 0 }, again.id)).status).toBe(200);
  });
  it("foreign transporter 404 body is identical to unknown-id 404 (no existence leak)", async () => {
    const { id } = await fresh();
    const b = await mk("TRANSPORTER", "Foreign");
    await as(b);
    const f = await callR(tGet, "GET", undefined, id);
    const u = await callR(tGet, "GET", undefined, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    expect(f.status).toBe(404);
    expect(await f.json()).toEqual(await u.json());
    const fa = await callR(accept, "POST", { version: 0 }, id);
    const ua = await callR(accept, "POST", { version: 0 }, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    expect(await fa.json()).toEqual(await ua.json());
  });
  it("payload denylist: whole JSON text for INVOICED/PAID POs with rates, invoices, other parties", async () => {
    const { id } = await fresh(true);
    await db.run(sql`UPDATE purchase_orders SET status = 'INVOICED', rate_per_tonne_paise = 777700, total_paise = 7777000 WHERE id = (SELECT po_id FROM transport_requests WHERE id = ${id})`);
    await as(meena);
    const l = await (await callR(tList, "GET")).json();
    const g = await (await callR(tGet, "GET", undefined, id)).json();
    const text = JSON.stringify([l, g]);
    expect(text).not.toMatch(/777700|7777000|INVOICED|PAID|@x\.com|Ramu|ramu|password|hash|token|session/i);
    expect(g.data.poState).toBe("Dispatched");
    const allowed = ["id","poRef","status","version","poState","qtyKg","providerName","providerCity","distributorName","items","vehicleNo","driverName","driverPhone","pickupDate","note","rejectReason","createdAt","decidedAt"].sort();
    expect(Object.keys(g.data).sort()).toEqual(allowed);
  });
  it("list pagination bounds: limit/page abuse -> 400 or clamped, never leaks others", async () => {
    await as(meena);
    for (const qs of ["?limit=0", "?limit=100000", "?page=0", "?page=-1", "?limit=abc"]) {
      const res = await callR(tList, "GET", undefined, undefined, qs);
      expect([200, 400]).toContain(res.status);
      if (res.status === 200) expect((await res.json()).data.length).toBeLessThanOrEqual(100);
    }
  });
  it("fix1: REJECTED/CANCELLED payloads null address/pincode/driverPhone; open ones keep them", async () => {
    const open = await fresh();
    const rej = await fresh();
    const can = await fresh();
    await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = 'x' WHERE id = ${rej.id}`);
    await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED' WHERE id = ${can.id}`);
    await as(meena);
    const l = (await (await callR(tList, "GET")).json()).data as { id: string; driverPhone: string | null; items: { address: string | null; pincode: string | null; city: string }[] }[];
    for (const id of [rej.id, can.id]) {
      const row = l.find((r) => r.id === id)!;
      expect(row.driverPhone).toBeNull();
      expect(row.items.length).toBe(1);
      expect(row.items[0]).toMatchObject({ address: null, pincode: null });
      const g = (await (await callR(tGet, "GET", undefined, id)).json()).data;
      expect(g.driverPhone).toBeNull();
      expect(JSON.stringify(g)).not.toMatch(/12 Lake Rd|411001|9876543210/);
    }
    const o = l.find((r) => r.id === open.id)!;
    expect(o.driverPhone).toBe("9876543210");
    expect(o.items[0]).toMatchObject({ address: "12 Lake Rd", pincode: "411001" });
  });
  it("fix1: items of a REJECTED PO are excluded", async () => {
    const { p, id } = await fresh(false, "REJECTED");
    await as(meena);
    const g = (await (await callR(tGet, "GET", undefined, id)).json()).data;
    expect(g.items).toEqual([]);
    expect(p).toBeTruthy();
  });
  it("fix1: suspended distributor -> 409 INVALID_STATE on accept and reject, row untouched", async () => {
    const d = await mk("DISTRIBUTOR", "SuspD");
    const p = await po(d.id, anjani.id);
    const r = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await db.update(schema.users).set({ status: "REJECTED" }).where(eq(schema.users.id, d.id));
    await as(meena);
    for (const [route, body] of [[accept, { version: 0 }], [reject, { version: 0, reason: "no" }]] as const) {
      const res = await callR(route, "POST", body, r.id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
    expect((await one(r.id)).status).toBe("REQUESTED");
  });
  it("fix1: REQUESTED first in list and `requested` is the full count beyond 50", async () => {
    const t = await mk("TRANSPORTER", "Bulk");
    const { listForTransporter } = await import("@/server/services/transport-views");
    const actor = (await db.select().from(schema.users).where(eq(schema.users.id, t.id)))[0]!;
    const accepted: string[] = [];
    for (let k = 0; k < 3; k++) {
      const p = await po(giri.id, anjani.id);
      accepted.push((await arrangeTransport(db, { poId: p, transporterId: t.id, accept: true, now: Date.now() + 10_000 + k })).id);
    }
    for (let k = 0; k < 55; k++) {
      const p = await po(giri.id, anjani.id);
      await arrangeTransport(db, { poId: p, transporterId: t.id, accept: false, now: Date.now() - 100_000 - k });
    }
    const res = await listForTransporter(db, actor, { page: 1, limit: 50 });
    expect(res.requested).toBe(55);
    expect(res.rows).toHaveLength(50);
    expect(res.rows.every((r) => r.status === "REQUESTED")).toBe(true);
    const wide = await listForTransporter(db, actor, { page: 1, limit: 100 });
    expect(wide.rows.slice(0, 55).every((r) => r.status === "REQUESTED")).toBe(true);
  });
  it("fix1: REQUESTED on a DISPATCHED/INVOICED PO reads as Dispatched (UI buckets it to past)", async () => {
    await as(meena);
    for (const s of ["DISPATCHED", "INVOICED"]) {
      const p = await po(giri.id, anjani.id, s);
      const r = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
      const g = (await (await callR(tGet, "GET", undefined, r.id)).json()).data;
      expect(g).toMatchObject({ status: "REQUESTED", poState: "Dispatched" });
    }
  });
});
