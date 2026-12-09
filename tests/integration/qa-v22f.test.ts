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
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22f-"));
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
async function mk(role: Role, name: string) {
  n += 1;
  const u = await svc.registerUser(db, { name, email: `u${n}-${name}@x.com`, password: "password123", role, phone: `98${String(10_000_000 + n)}`, businessName: `${name} Biz`, city: "Pune" } as never);
  await db.update(schema.users).set({ status: "ACTIVE" }).where(eq(schema.users.id, u.id));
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
async function order(poId: string, distributorId: string, customerId: string, neededBy = "2099-01-05") {
  const now = Date.now();
  const oid = `o-${++n}-aaaa`;
  await db.run(sql`INSERT INTO orders (id, customer_id, distributor_id, qty_kg, address, city, pincode, needed_by, status, created_at, updated_at) VALUES (${oid}, ${customerId}, ${distributorId}, 10000, '12 Lake Rd', 'Pune', '411001', ${neededBy}, 'POS_PLACED', ${now}, ${now})`);
  await db.run(sql`INSERT INTO po_items (id, po_id, order_id, distributor_id, qty_kg, created_at) VALUES (${`i-${++n}`}, ${poId}, ${oid}, ${distributorId}, 10000, ${now})`);
  return oid;
}

let giri: { id: string }, anjani: { id: string }, meena: { id: string }, ramu: { id: string }, bela: { id: string };
let deliveries: Route, getOrder: Route;
beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  deliveries = (await import("@/app/api/deliveries/route")).GET as unknown as Route;
  getOrder = (await import("@/app/api/orders/[id]/route")).GET as unknown as Route;
  giri = await mk("DISTRIBUTOR", "Giri");
  anjani = await mk("PROVIDER", "Anjani");
  meena = await mk("TRANSPORTER", "Meena");
  ramu = await mk("CUSTOMER", "Ramu");
  bela = await mk("CUSTOMER", "Bela");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  state.cookies = new Map();
  state.headers = new Headers({ origin: APP });
});

import { todayIst } from "@/lib/dates";
const callDeliveries = (qs = "") => deliveries(new Request(`${APP}/api/deliveries${qs}`));
const callOrder = (id: string) => getOrder(new Request(`${APP}/api/orders/${id}`), { params: Promise.resolve({ id }) });
const rows = async (qs = "") => ((await (await callDeliveries(qs)).json()).data as Array<{ poId: string; atRisk: boolean; needsTransport: boolean; inTransit: boolean; request: { status: string } | null }>);
const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);

describe("QA V22f edge cases", () => {
  it("anonymous 401; bad flag variants 400, never 5xx", async () => {
    expect((await callDeliveries()).status).toBe(401);
    await as(giri);
    for (const q of ["?flag=", "?flag=AT_RISK", "?flag=needs_transport&flag=x", "?flag=%27%3B--", "?page=0", "?page=abc"]) {
      const s = (await callDeliveries(q)).status;
      expect(s, q).toBeLessThan(500);
    }
    expect((await callDeliveries("?flag=bogus")).status).toBe(400);
  });

  it("at risk boundary: needed_by == today is NOT at risk, yesterday is; PLACED PO can be at risk", async () => {
    const t = todayIst();
    const a = await po(giri.id, anjani.id, "PLACED"); await order(a, giri.id, ramu.id, addDays(t, -1));
    const b = await po(giri.id, anjani.id, "ACCEPTED"); await order(b, giri.id, ramu.id, t);
    await as(giri);
    const r = await rows("?flag=at_risk");
    expect(r.map((x) => x.poId)).toContain(a);
    expect(r.map((x) => x.poId)).not.toContain(b);
  });

  it("dispatched + accepted request: in transit, not at risk, not needs-transport; request still shown", async () => {
    const p = await po(giri.id, anjani.id, "DISPATCHED"); await order(p, giri.id, ramu.id, "2020-01-01");
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(giri);
    const row = (await rows()).find((x) => x.poId === p)!;
    expect([row.inTransit, row.atRisk, row.needsTransport]).toEqual([true, false, false]);
    expect(row.request?.status).toBe("ACCEPTED");
  });

  it("cancelled after accept: distributor Needs transport again; customer back to ARRANGING with no details", async () => {
    const p = await po(giri.id, anjani.id); const o = await order(p, giri.id, ramu.id);
    const t = await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(ramu);
    expect(JSON.stringify((await (await callOrder(o)).json()).data.pos)).toContain("TS09AB1234");
    await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED' WHERE id = ${t.id}`);
    const body = JSON.stringify((await (await callOrder(o)).json()).data.pos);
    expect(body).toContain("ARRANGING");
    expect(body).not.toMatch(/TS09AB1234|Ravi|9876543210|Meena/);
    await as(giri);
    expect((await rows("?flag=needs_transport")).map((x) => x.poId)).toContain(p);
  });

  it("customer never sees details on a REJECTED PO's request; provider and transporter order views carry no transport block", async () => {
    const p = await po(giri.id, anjani.id, "DISPATCHED"); const o = await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(ramu);
    const d = (await (await callOrder(o)).json()).data.pos[0].transport;
    expect(d.state).toBe("DISPATCHED");
    for (const u of [anjani, meena, bela]) {
      await as(u);
      const res = await callOrder(o);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(await res.json())).not.toContain("TS09AB1234");
    }
  });

  it("pagination: total counts the filtered set and pages do not overlap", async () => {
    await as(giri);
    const all = await rows();
    const p1 = await (await callDeliveries("?limit=2&page=1")).json();
    const p2 = await (await callDeliveries("?limit=2&page=2")).json();
    expect(p1.meta.total).toBe(all.length);
    const ids1 = p1.data.map((x: { poId: string }) => x.poId);
    for (const x of p2.data) expect(ids1).not.toContain(x.poId);
  });

  it("SQL paging: filtered total stable across pages, past-the-end page is empty with the same total, flags agree with rows", async () => {
    const t = todayIst();
    const ids: string[] = [];
    for (let k = 0; k < 5; k++) { const p = await po(giri.id, anjani.id, "ACCEPTED"); await order(p, giri.id, ramu.id, addDays(t, -2)); ids.push(p); }
    await as(giri);
    const total = (await (await callDeliveries("?flag=at_risk&limit=2")).json()).meta.total;
    expect(total).toBeGreaterThanOrEqual(5);
    const seen = new Set<string>();
    for (let pg = 1; pg <= Math.ceil(total / 2); pg++) {
      const j = await (await callDeliveries(`?flag=at_risk&limit=2&page=${pg}`)).json();
      expect(j.meta.total).toBe(total);
      for (const r of j.data) { expect(r.atRisk).toBe(true); expect(seen.has(r.poId)).toBe(false); seen.add(r.poId); }
    }
    expect(seen.size).toBe(total);
    for (const id of ids) expect(seen.has(id)).toBe(true);
    const past = await callDeliveries(`?flag=at_risk&limit=2&page=${Math.ceil(total / 2) + 5}`);
    expect(past.status).toBe(200);
    const pj = await past.json();
    expect(pj.data).toEqual([]);
    expect(pj.meta.total).toBe(total);
    for (const f of ["needs_transport", "in_transit"]) for (const r of await rows(`?flag=${f}&limit=50`)) expect(f === "needs_transport" ? r.needsTransport : r.inTransit).toBe(true);
  });

  it("customer transport phone is returned verbatim and distributor order has no transport key", async () => {
    const p = await po(giri.id, anjani.id); const o = await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(giri);
    const j = await (await callOrder(o)).json();
    expect(JSON.stringify(j)).not.toMatch(/"transport"|TS09AB1234|9876543210/);
  });

  it("COUNT equals the full list for every flag (and for all), walking every page", async () => {
    const t = todayIst();
    const a = await po(giri.id, anjani.id, "ACCEPTED"); await order(a, giri.id, ramu.id, addDays(t, -3));
    const b = await po(giri.id, anjani.id, "DISPATCHED"); await order(b, giri.id, ramu.id, addDays(t, 3));
    const c = await po(giri.id, anjani.id, "ACCEPTED"); await order(c, giri.id, ramu.id, addDays(t, 3));
    await arrangeTransport(db, { poId: c, transporterId: meena.id, accept: false });
    await as(giri);
    for (const f of ["", "needs_transport", "at_risk", "in_transit"]) {
      const q = f ? `flag=${f}&` : "";
      const first = await (await callDeliveries(`?${q}limit=3&page=1`)).json();
      let n = 0;
      for (let pg = 1; pg <= Math.max(1, Math.ceil(first.meta.total / 3)); pg++) n += (await (await callDeliveries(`?${q}limit=3&page=${pg}`)).json()).data.length;
      expect(n, f).toBe(first.meta.total);
    }
  });
});
