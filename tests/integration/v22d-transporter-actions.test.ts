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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22d-"));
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
  const u = await svc.registerUser(db, { name, email: `u${n}-${name}@x.com`, password: "password123", role, phone: `98${String(10_000_000 + n)}`, businessName: `${name} Biz`, city: "Pune" } as never);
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


let giri: { id: string }, anjani: { id: string }, meena: { id: string }, ramu: { id: string }, other: { id: string };
let tList: Route, tGet: Route, accept: Route, reject: Route, edit: Route, dList: Route;
beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  tList = (await import("@/app/api/transport-requests/route")).GET as unknown as Route;
  tGet = (await import("@/app/api/transport-requests/[id]/route")).GET as unknown as Route;
  edit = (await import("@/app/api/transport-requests/[id]/route")).PATCH as unknown as Route;
  accept = (await import("@/app/api/transport-requests/[id]/accept/route")).POST as unknown as Route;
  reject = (await import("@/app/api/transport-requests/[id]/reject/route")).POST as unknown as Route;
  dList = tList;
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

describe("accept", () => {
  it("happy path: REQUESTED -> ACCEPTED, version+1, decided_at set, PO untouched", async () => {
    const { p, id } = await fresh();
    await as(meena);
    const res = await callR(accept, "POST", { version: 0 }, id);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ version: 1 });
    expect(await one(id)).toMatchObject({ status: "ACCEPTED", version: 1 });
    expect((await one(id)).decided_at).not.toBeNull();
    const [pv] = await db.all<{ version: number; status: string }>(sql`SELECT version, status FROM purchase_orders WHERE id = ${p}`);
    expect(pv).toEqual({ version: 0, status: "ACCEPTED" });
  });
  it("non-REQUESTED -> 409 INVALID_STATE (accepted, rejected, cancelled)", async () => {
    await as(meena);
    for (const s of ["ACCEPTED", "REJECTED", "CANCELLED"]) {
      const { id } = await fresh();
      await db.run(sql`UPDATE transport_requests SET status = ${s}, reject_reason = ${s === "REJECTED" ? "x" : null} WHERE id = ${id}`);
      const res = await callR(accept, "POST", { version: 0 }, id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
  });
  it("edit then accept with the old version -> 409 STALE; fresh version works", async () => {
    const { id } = await fresh();
    await as(giri);
    expect((await callR(edit, "PATCH", { version: 0, driverName: "Suresh Rao" }, id)).status).toBe(200);
    await as(meena);
    const res = await callR(accept, "POST", { version: 0 }, id);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("STALE");
    expect((await callR(accept, "POST", { version: 1 }, id)).status).toBe(200);
  });
  it("another transporter, unknown id -> 404; other roles 403; anon 401; bad origin 403", async () => {
    const { id } = await fresh();
    const b = await mk("TRANSPORTER", "MeenaB");
    await as(b);
    expect((await callR(accept, "POST", { version: 0 }, id)).status).toBe(404);
    expect((await callR(reject, "POST", { version: 0, reason: "no" }, id)).status).toBe(404);
    expect((await callR(accept, "POST", { version: 0 }, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).status).toBe(404);
    for (const u of [giri, anjani, ramu]) {
      await as(u);
      expect((await callR(accept, "POST", { version: 0 }, id)).status).toBe(403);
    }
    state.cookies = new Map();
    expect((await callR(accept, "POST", { version: 0 }, id)).status).toBe(401);
    await as(meena);
    state.headers = new Headers({ origin: "http://evil.example" });
    expect((await callR(accept, "POST", { version: 0 }, id)).status).toBe(403);
    expect((await one(id)).status).toBe("REQUESTED");
  });
  it("PO no longer ACCEPTED -> 409 INVALID_STATE for accept and reject, row untouched", async () => {
    const { id } = await fresh(false, "REJECTED");
    await as(meena);
    for (const [r, b] of [[accept, { version: 0 }], [reject, { version: 0, reason: "no" }]] as const) {
      const res = await callR(r, "POST", b, id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
    expect((await one(id)).status).toBe("REQUESTED");
  });
  it("revoked distributor -> 409 INVALID_STATE for accept and reject", async () => {
    const d = await mk("DISTRIBUTOR", "Gone");
    const p = await po(d.id, anjani.id);
    const t = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await db.run(sql`UPDATE users SET status = 'REJECTED' WHERE id = ${d.id}`);
    await as(meena);
    for (const [r, b] of [[accept, { version: 0 }], [reject, { version: 0, reason: "no" }]] as const) {
      const res = await callR(r, "POST", b, t.id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
    expect((await one(t.id)).status).toBe("REQUESTED");
  });
  it("bad body -> 400 VALIDATION", async () => {
    const { id } = await fresh();
    await as(meena);
    for (const b of [{}, { version: -1 }, { version: 0, extra: 1 }, { version: "0" }]) {
      const res = await callR(accept, "POST", b, id);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("VALIDATION");
    }
    expect((await callR(accept, "POST", { version: 0 }, "not-a-uuid")).status).toBe(400);
  });
});

describe("reject", () => {
  it("happy path with reason; frees the PO for a new request", async () => {
    const { p, id } = await fresh();
    await as(meena);
    const res = await callR(reject, "POST", { version: 0, reason: "  No truck free  " }, id);
    expect(res.status).toBe(200);
    expect(await one(id)).toMatchObject({ status: "REJECTED", version: 1, reject_reason: "No truck free" });
    await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
  });
  it("missing/blank/too long/control-char reason -> 400 VALIDATION, row untouched", async () => {
    const { id } = await fresh();
    await as(meena);
    for (const reason of [undefined, "", "   ", "x".repeat(301), "bad\u0007bell"]) {
      const res = await callR(reject, "POST", { version: 0, reason }, id);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("VALIDATION");
    }
    expect((await one(id)).status).toBe("REQUESTED");
  });
  it("non-REQUESTED 409 INVALID_STATE; stale 409 STALE", async () => {
    const { id } = await fresh(true);
    await as(meena);
    expect((await (await callR(reject, "POST", { version: 0, reason: "no" }, id)).json()).code).toBe("INVALID_STATE");
    const f = await fresh();
    await db.run(sql`UPDATE transport_requests SET version = 3 WHERE id = ${f.id}`);
    expect((await (await callR(reject, "POST", { version: 0, reason: "no" }, f.id)).json()).code).toBe("STALE");
  });
});

describe("races: one winner (service calls, no shared cookie)", () => {
  const user = async (u: { id: string }) => (await db.select().from(schema.users).where(eq(schema.users.id, u.id)))[0];
  it("accept vs cancel", async () => {
    const { id } = await fresh();
    const [m, g, tr] = [await user(meena), await user(giri), await import("@/server/services/transport-requests")];
    const out = await Promise.allSettled([tr.acceptTransportRequest(db, m, id, { version: 0 }), tr.cancelTransportRequest(db, g, id, { version: 0 })]);
    expect(out.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(["ACCEPTED", "CANCELLED"]).toContain((await one(id)).status);
    expect((await one(id)).version).toBe(1);
  });
  it("edit vs accept", async () => {
    const { id } = await fresh();
    const [m, g, tr] = [await user(meena), await user(giri), await import("@/server/services/transport-requests")];
    const out = await Promise.allSettled([tr.acceptTransportRequest(db, m, id, { version: 0 }), tr.editTransportRequest(db, g, id, { version: 0, note: "gate 2" })]);
    expect(out.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await one(id)).version).toBe(1);
  });
  it("double accept and accept vs reject", async () => {
    const { id } = await fresh();
    const [m, tr] = [await user(meena), await import("@/server/services/transport-requests")];
    const a = await Promise.allSettled([tr.acceptTransportRequest(db, m, id, { version: 0 }), tr.acceptTransportRequest(db, m, id, { version: 0 })]);
    expect(a.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    const f = await fresh();
    const c = await Promise.allSettled([tr.acceptTransportRequest(db, m, f.id, { version: 0 }), tr.rejectTransportRequest(db, m, f.id, { version: 0, reason: "no" })]);
    expect(c.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await one(f.id)).version).toBe(1);
  });
});

describe("transporter reads", () => {
  it("list is only my requests; status filter; item details; poState; foreign get 404", async () => {
    const b = await mk("TRANSPORTER", "MeenaC");
    const mine = await fresh();
    const p2 = await po(giri.id, anjani.id);
    await arrangeTransport(db, { poId: p2, transporterId: b.id, accept: false });
    await as(meena);
    const body = await (await callR(tList, "GET")).json();
    const ids = body.data.map((r: { id: string }) => r.id);
    expect(ids).toContain(mine.id);
    expect(body.data.every((r: { transporterName?: string }) => r.transporterName === undefined)).toBe(true);
    const row = body.data.find((r: { id: string }) => r.id === mine.id);
    expect(row).toMatchObject({ status: "REQUESTED", poState: "Awaiting dispatch", qtyKg: 10000, providerName: "Anjani Biz", providerCity: "Pune", distributorName: "Giri Biz" });
    expect(row.items).toEqual([{ qtyKg: 10000, address: "12 Lake Rd", city: "Pune", pincode: "411001", neededBy: "2099-01-05" }]);
    const acc = await (await callR(tList, "GET", undefined, undefined, "?status=ACCEPTED")).json();
    expect(acc.data.every((r: { status: string }) => r.status === "ACCEPTED")).toBe(true);
    expect((await callR(tList, "GET", undefined, undefined, "?status=BOGUS")).status).toBe(400);
    expect((await callR(tGet, "GET", undefined, mine.id)).status).toBe(200);
    await as(b);
    expect((await callR(tGet, "GET", undefined, mine.id)).status).toBe(404);
    const bList = await (await callR(tList, "GET")).json();
    expect(bList.data.map((r: { id: string }) => r.id)).not.toContain(mine.id);
  });
  it("REJECTED/CANCELLED: address, pincode and driver phone are null; rejected-PO items are filtered; denylist holds", async () => {
    const rej = await fresh();
    const can = await fresh();
    await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = 'no' WHERE id = ${rej.id}`);
    await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED' WHERE id = ${can.id}`);
    await as(meena);
    for (const id of [rej.id, can.id]) {
      const { data } = await (await callR(tGet, "GET", undefined, id)).json();
      expect(data.driverPhone).toBeNull();
      expect(data.items).toEqual([{ qtyKg: 10000, address: null, city: "Pune", pincode: null, neededBy: "2099-01-05" }]);
      const text = JSON.stringify(data);
      expect(text).not.toMatch(/Lake Rd|411001|9876543210/);
    }
    const dead = await fresh(false, "REJECTED");
    expect((await (await callR(tGet, "GET", undefined, dead.id)).json()).data.items).toEqual([]);
  });
  it("open requests are never hidden by the page cap: they sort first and requested counts all", async () => {
    const svcV = await import("@/server/services/transport-views");
    const [m] = await db.select().from(schema.users).where(eq(schema.users.id, meena.id));
    const first = await svcV.listForTransporter(db, m, { page: 1, limit: 1 });
    expect(first.requested).toBeGreaterThan(0);
    expect(first.rows[0].status).toBe("REQUESTED");
  });
  it("INVOICED/PAID/DISPATCHED PO show as Dispatched", async () => {
    await as(meena);
    for (const s of ["DISPATCHED", "INVOICED", "PAID"]) {
      const p = await po(giri.id, anjani.id, s);
      const t = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: true });
      expect((await (await callR(tGet, "GET", undefined, t.id)).json()).data.poState).toBe("Dispatched");
    }
  });
  it("key denylist over every transporter payload; no phones/emails of users; no customer name", async () => {
    const { id } = await fresh(true);
    await db.run(sql`UPDATE purchase_orders SET rate_per_tonne_paise = 555500, total_paise = 5555000 WHERE id = (SELECT po_id FROM transport_requests WHERE id = ${id})`);
    await as(meena);
    const l = await (await callR(tList, "GET")).json();
    const g = await (await callR(tGet, "GET", undefined, id)).json();
    const keys = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
    for (const k of [...keys(l.data), ...keys(g.data)]) expect(k).not.toMatch(/rate|total|amount|paise|invoice|payment|email|balance|customer/i);
    const text = JSON.stringify([l.data, g.data]);
    expect(text).not.toMatch(/555500|5555000|@x\.com|Ramu/);
    const phones = await db.all<{ phone: string }>(sql`SELECT phone FROM users WHERE phone IS NOT NULL`);
    expect(phones.length).toBeGreaterThan(3);
    for (const { phone } of phones) expect(text).not.toContain(phone);
  });
  it("distributor list/get unchanged; customer/provider 403", async () => {
    const { id } = await fresh();
    await as(giri);
    const l = await (await callR(dList, "GET")).json();
    expect(l.data.find((r: { id: string }) => r.id === id)).toHaveProperty("transporterName");
    await as(other);
    expect((await callR(tGet, "GET", undefined, id)).status).toBe(404);
    for (const u of [anjani, ramu]) {
      await as(u);
      expect((await callR(tList, "GET")).status).toBe(403);
      expect((await callR(tGet, "GET", undefined, id)).status).toBe(403);
    }
  });
  it("transporter cannot reach PO/order/invoice/balance routes", async () => {
    await as(meena);
    for (const [path, name] of [["@/app/api/pos/route", "GET"], ["@/app/api/orders/route", "GET"], ["@/app/api/balances/route", "GET"]] as const) {
      const mod = (await import(path)) as Record<string, Route>;
      expect(mod[name]).toBeDefined();
      expect((await callR(mod[name], "GET")).status).toBe(403);
    }
  });
});
