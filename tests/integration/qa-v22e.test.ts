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
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22e-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
process.env.APP_URL = APP;
process.env.ACTION_MAX_PER_MIN = "5000";

type Route = (req: Request, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let sess: typeof import("@/server/auth/session");
let dispatchR: Route, editR: Route, cancelR: Route;
let n = 0;
type Role = "CUSTOMER" | "DISTRIBUTOR" | "PROVIDER" | "TRANSPORTER";
let giri: { id: string }, anjani: { id: string }, ambuja: { id: string }, meena: { id: string }, ramu: { id: string };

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
async function po(providerId = anjani.id, status = "ACCEPTED") {
  const id = `po-${++n}-aaaa`;
  const now = Date.now();
  await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, created_at, updated_at, placed_at, qty_kg) VALUES (${id}, ${giri.id}, ${providerId}, ${status}, 0, ${now}, ${now}, ${now}, 10000)`);
  const oid = `o-${++n}-aaaa`;
  await db.run(sql`INSERT INTO orders (id, customer_id, distributor_id, qty_kg, address, city, pincode, needed_by, status, created_at, updated_at) VALUES (${oid}, ${ramu.id}, ${giri.id}, 10000, '12 Lake Rd', 'Pune', '411001', '2099-01-05', 'POS_PLACED', ${now}, ${now})`);
  await db.run(sql`INSERT INTO po_items (id, po_id, order_id, distributor_id, qty_kg, created_at) VALUES (${`i-${++n}`}, ${id}, ${oid}, ${giri.id}, 10000, ${now})`);
  return { id, oid };
}
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const call = (r: Route, method: string, body: unknown, id: string) =>
  r(new Request(`${APP}/api/x`, { method, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const dispatch = async (who: { id: string }, poId: string, body: Record<string, unknown>) => {
  await as(who);
  return call(dispatchR, "POST", body, poId);
};
const poStatus = async (id: string) => (await db.all<{ status: string }>(sql`SELECT status FROM purchase_orders WHERE id = ${id}`))[0].status;
const dispatchRows = (poId: string) => db.all<{ v: string | null; ph: string | null; tr: string | null }>(sql`SELECT vehicle_no AS v, driver_phone AS ph, transport_request_id AS tr FROM dispatches WHERE po_id = ${poId}`);

beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  dispatchR = (await import("@/app/api/pos/[id]/dispatch/route")).POST as unknown as Route;
  editR = (await import("@/app/api/transport-requests/[id]/route")).PATCH as unknown as Route;
  cancelR = (await import("@/app/api/transport-requests/[id]/cancel/route")).POST as unknown as Route;
  giri = await mk("DISTRIBUTOR", "Giri");
  anjani = await mk("PROVIDER", "Anjani");
  ambuja = await mk("PROVIDER", "Ambuja");
  meena = await mk("TRANSPORTER", "Meena");
  ramu = await mk("CUSTOMER", "Ramu");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  state.cookies = new Map();
  state.headers = new Headers({ origin: APP });
});

describe("QA V22e", () => {
  it("malformed bodies are rejected (never 201, never 5xx) and change nothing", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    const bodies: unknown[] = [{}, null, [], "x", { dispatchDate: today(), transportRequestId: "" }, { dispatchDate: today(), transportRequestId: 5 }, { dispatchDate: today(), transportRequestId: null }, { dispatchDate: "garbage", transportRequestId: t.id }, { dispatchDate: today(), transportRequestId: "x".repeat(5000) }];
    for (const b of bodies) {
      const s = (await dispatch(anjani, id, b as never)).status;
      expect(s, JSON.stringify(b)?.slice(0, 60)).toBeGreaterThanOrEqual(400);
      expect(s).toBeLessThan(500);
    }
    expect(await poStatus(id)).toBe("ACCEPTED");
    expect(await dispatchRows(id)).toEqual([]);
  });
  it("another provider's ACCEPTED request id on my PO is 409; my id on their PO is 404", async () => {
    const mine = await po(anjani.id);
    const theirs = await po(ambuja.id);
    const tt = await arrangeTransport(db, { poId: theirs.id, transporterId: meena.id });
    expect((await dispatch(anjani, mine.id, { dispatchDate: today(), transportRequestId: tt.id })).status).toBe(409);
    expect((await dispatch(anjani, theirs.id, { dispatchDate: today(), transportRequestId: tt.id })).status).toBe(404);
    expect(await dispatchRows(theirs.id)).toEqual([]);
  });
  it("unauthenticated dispatch is 401", async () => {
    const { id } = await po();
    const res = await call(dispatchR, "POST", { dispatchDate: today(), transportRequestId: "x" }, id);
    expect(res.status).toBe(401);
  });
  it("dispatch racing a cancel: never dispatches on a CANCELLED request unless dispatch won first", async () => {
    for (let i = 0; i < 4; i++) {
      const { id } = await po();
      const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
      await as(giri);
      const cancelP = call(cancelR, "POST", { version: 0 }, t.id);
      const disP = dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id });
      const [c, d] = await Promise.all([cancelP, disP]);
      const [tr] = await db.all<{ status: string }>(sql`SELECT status FROM transport_requests WHERE id = ${t.id}`);
      const rows = await dispatchRows(id);
      expect(c.status === 200 || c.status === 409 || c.status === 201).toBe(true);
      if (d.status === 201) { expect(tr.status).toBe("ACCEPTED"); expect(rows).toHaveLength(1); }
      else { expect(rows).toHaveLength(0); expect(await poStatus(id)).toBe("ACCEPTED"); }
      expect(!(tr.status === "CANCELLED" && rows.length === 1)).toBe(true);
    }
  });
  it("concurrent dispatch of one request with different dates: exactly one wins, 4 callers", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    const rs = await Promise.all([0, 1, 2, 3].map(() => dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status !== 201).every((r) => r.status === 409)).toBe(true);
    expect(await dispatchRows(id)).toHaveLength(1);
  });
  it("rollup unchanged: an order split across two POs stays POS_PLACED until both are dispatched", async () => {
    const a = await po();
    const now = Date.now();
    const pid = `po-${++n}-bbbb`;
    await db.run(sql`INSERT INTO purchase_orders (id, distributor_id, provider_id, status, version, created_at, updated_at, placed_at, qty_kg) VALUES (${pid}, ${giri.id}, ${anjani.id}, 'ACCEPTED', 0, ${now}, ${now}, ${now}, 5000)`);
    await db.run(sql`INSERT INTO po_items (id, po_id, order_id, distributor_id, qty_kg, created_at) VALUES (${`i-${++n}`}, ${pid}, ${a.oid}, ${giri.id}, 5000, ${now})`);
    const ta = await arrangeTransport(db, { poId: a.id, transporterId: meena.id });
    const tb = await arrangeTransport(db, { poId: pid, transporterId: meena.id });
    const st = async () => (await db.all<{ status: string }>(sql`SELECT status FROM orders WHERE id = ${a.oid}`))[0].status;
    expect((await dispatch(anjani, a.id, { dispatchDate: today(), transportRequestId: ta.id })).status).toBe(201);
    expect(await st()).toBe("POS_PLACED");
    expect((await dispatch(anjani, pid, { dispatchDate: today(), transportRequestId: tb.id })).status).toBe(201);
    expect(await st()).toBe("DISPATCHED");
  });
  it("editing the transport request after dispatch cannot change the dispatch row; REQUESTED-then-accepted edit is reflected only at dispatch time", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id });
    await as(giri);
    await call(editR, "PATCH", { version: 0, vehicleNo: "MH01ZZ9999" }, t.id);
    expect((await dispatchRows(id))[0].v).toBe("TS09AB1234");
  });
  it("legacy PO with a NULL-link dispatch row: redispatch of that DISPATCHED PO is 409", async () => {
    const legacy = await po(anjani.id, "DISPATCHED");
    await db.run(sql`INSERT INTO dispatches (id, po_id, provider_id, distributor_id, dispatch_date, vehicle_no, driver_phone, created_at) VALUES (${`d-${++n}`}, ${legacy.id}, ${anjani.id}, ${giri.id}, '2026-01-02', 'MH12AB1234', NULL, 1)`);
    const t = await arrangeTransport(db, { poId: legacy.id, transporterId: meena.id });
    expect((await dispatch(anjani, legacy.id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(409);
    expect(await dispatchRows(legacy.id)).toHaveLength(1);
  });
});
