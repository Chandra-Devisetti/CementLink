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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22f-"));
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

let giri: { id: string }, other: { id: string }, anjani: { id: string }, meena: { id: string }, ramu: { id: string }, bela: { id: string };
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
  other = await mk("DISTRIBUTOR", "Other");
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

const callDeliveries = (qs = "") => deliveries(new Request(`${APP}/api/deliveries${qs}`));
const callOrder = (id: string) => getOrder(new Request(`${APP}/api/orders/${id}`), { params: Promise.resolve({ id }) });
const poIds = async (qs = "") => ((await (await callDeliveries(qs)).json()).data as Array<{ poId: string }>).map((r) => r.poId);

describe("GET /api/deliveries", () => {
  it("is DISTRIBUTOR only; other roles 403", async () => {
    for (const u of [ramu, anjani, meena]) {
      await as(u);
      expect((await callDeliveries()).status).toBe(403);
    }
  });

  it("scopes to the caller's own POs, never DRAFT or REJECTED", async () => {
    const mine = await po(giri.id, anjani.id);
    const draft = await po(giri.id, anjani.id, "DRAFT");
    const rej = await po(giri.id, anjani.id, "REJECTED");
    const theirs = await po(other.id, anjani.id);
    await as(giri);
    const ids = await poIds();
    expect(ids).toContain(mine);
    expect(ids).not.toContain(draft);
    expect(ids).not.toContain(rej);
    expect(ids).not.toContain(theirs);
    await as(other);
    const o = await poIds();
    expect(o).toContain(theirs);
    expect(o).not.toContain(mine);
  });

  it("another distributor never sees my transport request details", async () => {
    const p = await po(giri.id, anjani.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(other);
    expect(JSON.stringify(await (await callDeliveries()).json())).not.toContain("TS09AB1234");
  });

  it("needs_transport: ACCEPTED PO without an open request, cleared once requested, back after REJECTED", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    expect(await poIds("?flag=needs_transport")).toContain(p);
    const t = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    expect(await poIds("?flag=needs_transport")).not.toContain(p);
    await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = 'no' WHERE id = ${t.id}`);
    expect(await poIds("?flag=needs_transport")).toContain(p);
    const row = ((await (await callDeliveries("?flag=needs_transport")).json()).data as Array<{ poId: string; request: { status: string } | null }>).find((r) => r.poId === p);
    expect(row?.request?.status).toBe("REJECTED");
  });

  it("at_risk: needed-by before today and not dispatched; in_transit: DISPATCHED", async () => {
    const late = await po(giri.id, anjani.id);
    await order(late, giri.id, ramu.id, "2020-01-01");
    const fine = await po(giri.id, anjani.id);
    await order(fine, giri.id, ramu.id, "2099-01-01");
    const sent = await po(giri.id, anjani.id, "DISPATCHED");
    await order(sent, giri.id, ramu.id, "2020-01-01");
    await as(giri);
    const risk = await poIds("?flag=at_risk");
    expect(risk).toContain(late);
    expect(risk).not.toContain(fine);
    expect(risk).not.toContain(sent);
    const transit = await poIds("?flag=in_transit");
    expect(transit).toContain(sent);
    expect(transit).not.toContain(late);
  });

  it("no scan cap: an at-risk PO older than the 500 newest is listed and counted; paging + total are exact", async () => {
    const d = await mk("DISTRIBUTOR", "Cap");
    const now = Date.now();
    const old = await po(d.id, anjani.id);
    await order(old, d.id, ramu.id, "2020-01-01");
    await db.run(sql`UPDATE purchase_orders SET created_at = 1 WHERE id = ${old}`);
    const stmts = Array.from({ length: 505 }, (_, i) => sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, created_at, updated_at, placed_at, qty_kg) VALUES (${`cap-${i}`}, ${d.id}, ${anjani.id}, 'PLACED', 0, ${now + i}, ${now}, ${now}, 1000)`);
    for (const st of stmts) await db.run(st);
    await as(d);
    const res = await (await callDeliveries("?flag=at_risk")).json();
    expect(res.meta.total).toBe(1);
    expect(res.data.map((r: { poId: string }) => r.poId)).toEqual([old]);
    const all = await (await callDeliveries("?limit=50&page=11")).json();
    expect(all.meta.total).toBe(506);
    expect(all.data).toHaveLength(6);
  });

  it("rejects an unknown flag and out-of-range paging with 400", async () => {
    await as(giri);
    expect((await callDeliveries("?flag=bogus")).status).toBe(400);
    expect((await callDeliveries("?limit=500")).status).toBe(400);
    const res = await callDeliveries("?limit=1&page=1");
    expect((await res.json()).data.length).toBeLessThanOrEqual(1);
  });

  it("payload has no money, email or customer fields", async () => {
    const p = await po(giri.id, anjani.id);
    await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(giri);
    const data = (await (await callDeliveries()).json()).data;
    for (const k of keysOf(data)) expect(k).not.toMatch(/rate|total|amount|paise|invoice|payment|email|balance|customer/i);
    expect(JSON.stringify(data)).not.toMatch(/@x\.com/);
  });
});

const DENY = /rate|total|amount|paise|invoice|payment|email|balance/i;
const keysOf = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);
type Block = { state: string; transporterName?: string; vehicleNo?: string; driverName?: string; driverPhone?: string; pickupDate?: string };
const blocks = async (oid: string) => ((await (await callOrder(oid)).json()).data.pos as Array<{ poId: string; transport: Block }>);

describe("customer transport block on GET /api/orders/:id", () => {
  it("none / REQUESTED -> ARRANGING with no details", async () => {
    const p = await po(giri.id, anjani.id);
    const oid = await order(p, giri.id, ramu.id);
    await as(ramu);
    expect((await blocks(oid))[0].transport).toEqual({ state: "ARRANGING" });
    await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    const res = await callOrder(oid);
    expect((await blocks(oid))[0].transport).toEqual({ state: "ARRANGING" });
    expect(JSON.stringify(await res.json())).not.toContain("TS09AB1234");
  });

  it("ACCEPTED -> details (transporter, vehicle, driver name + phone, pickup); dispatched -> DISPATCHED", async () => {
    const p = await po(giri.id, anjani.id);
    const oid = await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id, pickupDate: "2099-02-02" });
    await as(ramu);
    expect((await blocks(oid))[0].transport).toEqual({
      state: "ARRANGED", transporterName: "Meena Biz", vehicleNo: "TS09AB1234", driverName: "Ravi Kumar", driverPhone: "9876543210", pickupDate: "2099-02-02",
    });
    await db.run(sql`UPDATE purchase_orders SET status = 'DISPATCHED' WHERE id = ${p}`);
    expect((await blocks(oid))[0].transport.state).toBe("DISPATCHED");
  });

  it("REJECTED and CANCELLED are never exposed, even when an older accepted-looking row exists", async () => {
    for (const s of ["REJECTED", "CANCELLED"]) {
      const p = await po(giri.id, anjani.id);
      const oid = await order(p, giri.id, ramu.id);
      const t = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
      await db.run(sql`UPDATE transport_requests SET status = ${s}, reject_reason = ${s === "REJECTED" ? "busy" : null} WHERE id = ${t.id}`);
      await as(ramu);
      const res = await callOrder(oid);
      const text = JSON.stringify(await res.json());
      expect(text).not.toContain("TS09AB1234");
      expect(text).not.toContain("busy");
      expect((await blocks(oid))[0].transport).toEqual({ state: "ARRANGING" });
    }
  });

  it("customer B never sees customer A's block: A's order is 404 for B, and B's own order omits A's combined PO", async () => {
    const shared = await po(giri.id, anjani.id);
    const orderA = await order(shared, giri.id, ramu.id);
    await arrangeTransport(db, { poId: shared, transporterId: meena.id });
    const other2 = await po(giri.id, anjani.id);
    const orderB = await order(other2, giri.id, bela.id);
    await as(bela);
    expect((await callOrder(orderA)).status).toBe(404);
    const res = await callOrder(orderB);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(shared);
    expect(text).not.toContain("TS09AB1234");
    expect((await blocks(orderB))[0].transport).toEqual({ state: "ARRANGING" });
  });

  it("combined PO: each customer sees the block only on an order that has items in it", async () => {
    const shared = await po(giri.id, anjani.id);
    const orderA = await order(shared, giri.id, ramu.id);
    const orderB = await order(shared, giri.id, bela.id);
    await arrangeTransport(db, { poId: shared, transporterId: meena.id });
    await as(ramu);
    expect((await blocks(orderA)).map((b) => b.poId)).toEqual([shared]);
    expect((await callOrder(orderB)).status).toBe(404);
    await as(bela);
    expect((await blocks(orderB))[0].transport.state).toBe("ARRANGED");
  });

  it("key denylist over customer transport blocks; no emails, no transporter user phone", async () => {
    const p = await po(giri.id, anjani.id);
    const oid = await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(ramu);
    for (const b of await blocks(oid)) {
      for (const k of keysOf(b.transport)) expect(k).not.toMatch(DENY);
      expect(Object.keys(b.transport).sort()).toEqual(["driverName", "driverPhone", "pickupDate", "state", "transporterName", "vehicleNo"]);
    }
    const text = JSON.stringify(await (await callOrder(oid)).json());
    expect(text).not.toMatch(/@x\.com/);
  });

  it("distributor's order view carries no customer transport block", async () => {
    const p = await po(giri.id, anjani.id);
    const oid = await order(p, giri.id, ramu.id);
    await arrangeTransport(db, { poId: p, transporterId: meena.id });
    await as(giri);
    const bs = await blocks(oid);
    expect(bs.length).toBeGreaterThan(0);
    for (const b of bs) expect("transport" in b).toBe(false);
  });
});
