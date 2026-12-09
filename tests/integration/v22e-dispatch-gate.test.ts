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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22e-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
process.env.APP_URL = APP;
process.env.ACTION_MAX_PER_MIN = "5000";

type Route = (req: Request, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let sess: typeof import("@/server/auth/session");
let dispatchR: Route, createR: Route, editR: Route, cancelR: Route;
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
  createR = (await import("@/app/api/pos/[id]/transport-requests/route")).POST as unknown as Route;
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

describe("dispatch gate (V22e)", () => {
  it("happy path: copies vehicle and driver phone from the request in SQL, links it, flips PO and order", async () => {
    const { id, oid } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    const res = await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id });
    expect(res.status).toBe(201);
    expect(await dispatchRows(id)).toEqual([{ v: "TS09AB1234", ph: "9876543210", tr: t.id }]);
    expect(await poStatus(id)).toBe("DISPATCHED");
    expect((await db.all<{ status: string }>(sql`SELECT status FROM orders WHERE id = ${oid}`))[0].status).toBe("DISPATCHED"); // rollup unchanged
  });
  it("no request, REQUESTED, REJECTED, CANCELLED: 409 TRANSPORT_NOT_ARRANGED and nothing changes", async () => {
    const none = await po();
    const r0 = await dispatch(anjani, none.id, { dispatchDate: today(), transportRequestId: "0192f3a4-5b6c-7d8e-9f01-23456789abcd" });
    expect(r0.status).toBe(409);
    expect((await r0.json()).code).toBe("TRANSPORT_NOT_ARRANGED");
    for (const s of ["REQUESTED", "REJECTED", "CANCELLED"]) {
      const p = await po();
      const t = await arrangeTransport(db, { poId: p.id, transporterId: meena.id, accept: false });
      if (s !== "REQUESTED") await db.run(sql`UPDATE transport_requests SET status = ${s}, reject_reason = ${s === "REJECTED" ? "busy" : null} WHERE id = ${t.id}`);
      const res = await dispatch(anjani, p.id, { dispatchDate: today(), transportRequestId: t.id });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("TRANSPORT_NOT_ARRANGED");
      expect(await poStatus(p.id)).toBe("ACCEPTED");
      expect(await dispatchRows(p.id)).toEqual([]);
    }
  });
  it("an ACCEPTED request that belongs to another PO is refused (wrong id)", async () => {
    const a = await po();
    const b = await po();
    const tb = await arrangeTransport(db, { poId: b.id, transporterId: meena.id });
    const res = await dispatch(anjani, a.id, { dispatchDate: today(), transportRequestId: tb.id });
    expect(res.status).toBe(409);
    expect(await dispatchRows(a.id)).toEqual([]);
    expect(await dispatchRows(b.id)).toEqual([]);
  });
  it("forgery: PO a has its own ACCEPTED request, the body sends b's ACCEPTED id -> 409, no rows for either", async () => {
    const a = await po();
    const b = await po();
    await arrangeTransport(db, { poId: a.id, transporterId: meena.id });
    const tb = await arrangeTransport(db, { poId: b.id, transporterId: meena.id });
    const res = await dispatch(anjani, a.id, { dispatchDate: today(), transportRequestId: tb.id });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("TRANSPORT_NOT_ARRANGED");
    expect(await dispatchRows(a.id)).toEqual([]);
    expect(await dispatchRows(b.id)).toEqual([]);
    expect(await poStatus(a.id)).toBe("ACCEPTED");
  });
  it("request cancelled between the pre-read and the batch: 409 TRANSPORT_NOT_ARRANGED, nothing written", async () => {
    const { dispatchPo } = await import("@/server/services/po-provider");
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    const [actor] = await db.select().from(schema.users).where(eq(schema.users.id, anjani.id));
    let fired = false;
    const racing = new Proxy(db, {
      get(target, prop, recv) {
        if (prop === "all") {
          return async (q: { queryChunks: unknown[] }) => {
            if (!fired && JSON.stringify(q.queryChunks).includes("DISTINCT order_id")) {
              fired = true;
              await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED', cancelled_at = ${Date.now()} WHERE id = ${t.id}`);
            }
            return (target as never as { all: (x: unknown) => Promise<unknown> }).all(q);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await expect(dispatchPo(racing as never, actor as never, id, { dispatchDate: today(), transportRequestId: t.id })).rejects.toMatchObject({ httpStatus: 409, code: "TRANSPORT_NOT_ARRANGED" });
    expect(fired).toBe(true);
    expect(await dispatchRows(id)).toEqual([]);
    expect(await poStatus(id)).toBe("ACCEPTED");
  });
  it("malformed bodies are clean 4xx: empty body 400, bad id 400, unknown key plus bad id 422 with all fields", async () => {
    const { id } = await po();
    expect((await dispatch(anjani, id, {})).status).toBe(400);
    expect((await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: "x" })).status).toBe(400);
    const r = await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: "x", vehicleNo: "A" });
    expect(r.status).toBe(422);
    expect(Object.keys((await r.json()).fields).sort()).toEqual(["_", "transportRequestId"]);
  });
  it("old free-text fields (and any unknown key) are 422 even with a valid request", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    for (const extra of [{ vehicleNo: "MH12AB9999" }, { driverPhone: "9123456780" }, { foo: 1 }]) {
      expect((await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id, ...extra })).status).toBe(422);
    }
    expect((await dispatch(anjani, id, { dispatchDate: today() })).status).toBe(400); // id missing
    expect(await poStatus(id)).toBe("ACCEPTED");
  });
  it("vehicle and driver phone cannot be forged: the dispatch row always carries the request's values", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    await db.run(sql`UPDATE transport_requests SET vehicle_no = 'KA01XY0001', driver_phone = '9000011111' WHERE id = ${t.id}`);
    await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id });
    expect(await dispatchRows(id)).toEqual([{ v: "KA01XY0001", ph: "9000011111", tr: t.id }]);
  });
  it("another provider's PO is 404 and the request is not consumed; non-providers 403", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    expect((await dispatch(ambuja, id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(404);
    expect((await dispatch(giri, id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(403);
    expect((await dispatch(meena, id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(403);
    expect(await dispatchRows(id)).toEqual([]);
  });
  it("a request cannot be reused: second dispatch of the same PO is 409", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    const body = { dispatchDate: today(), transportRequestId: t.id };
    const rs = await Promise.all([1, 2, 3].map(() => dispatch(anjani, id, body)));
    expect(rs.map((r) => r.status).filter((s) => s === 201)).toHaveLength(1);
    expect((await dispatchRows(id))).toHaveLength(1);
    expect((await dispatch(anjani, id, body)).status).toBe(409);
  });
  it("date rule unchanged: future date is 422", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    expect((await dispatch(anjani, id, { dispatchDate: "2099-01-01", transportRequestId: t.id })).status).toBe(422);
  });
  it("after dispatch, creating, editing or cancelling transport is 409", async () => {
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    expect((await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(201);
    await as(giri);
    const create = await call(createR, "POST", { transporterId: meena.id, vehicleNo: "TS09AB1234", driverName: "Ravi Kumar", driverPhone: "9876543210", pickupDate: today() }, id);
    expect(create.status).toBe(409);
    expect((await call(editR, "PATCH", { version: 0, driverName: "Suresh Rao" }, t.id)).status).toBe(409);
    expect((await call(cancelR, "POST", { version: 0 }, t.id)).status).toBe(409);
    expect((await dispatchRows(id))[0].v).toBe("TS09AB1234");
  });
  it("legacy dispatch rows (NULL transport_request_id) are untouched by new dispatches", async () => {
    const legacy = await po(anjani.id, "DISPATCHED");
    await db.run(sql`INSERT INTO dispatches (id, po_id, provider_id, distributor_id, dispatch_date, vehicle_no, driver_phone, created_at) VALUES (${`d-${++n}`}, ${legacy.id}, ${anjani.id}, ${giri.id}, '2026-01-02', 'MH12AB1234', NULL, 1)`);
    const { id } = await po();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id });
    expect((await dispatch(anjani, id, { dispatchDate: today(), transportRequestId: t.id })).status).toBe(201);
    expect(await dispatchRows(legacy.id)).toEqual([{ v: "MH12AB1234", ph: null, tr: null }]);
  });

  it("provider transport view: status always, details only when ACCEPTED; other provider sees nothing; ready ids", async () => {
    const { transportForProvider, transportReadyPoIds } = await import("@/server/services/transport-views");
    const [a, b] = await db.select().from(schema.users).where(eq(schema.users.id, anjani.id));
    const [amb] = await db.select().from(schema.users).where(eq(schema.users.id, ambuja.id));
    expect(a).toBeTruthy(); expect(b).toBeUndefined();
    const { id } = await po();
    expect(await transportForProvider(db, a, id)).toBeNull();
    const t = await arrangeTransport(db, { poId: id, transporterId: meena.id, accept: false });
    expect(await transportForProvider(db, a, id)).toMatchObject({ status: "REQUESTED", details: null });
    expect(JSON.stringify(await transportForProvider(db, a, id))).not.toContain("9876543210");
    expect((await transportReadyPoIds(db, a, [id])).size).toBe(0);
    await db.run(sql`UPDATE transport_requests SET status = 'ACCEPTED' WHERE id = ${t.id}`);
    expect(await transportForProvider(db, a, id)).toMatchObject({ status: "ACCEPTED", details: { vehicleNo: "TS09AB1234", driverPhone: "9876543210" } });
    expect([...(await transportReadyPoIds(db, a, [id]))]).toEqual([id]);
    expect(await transportForProvider(db, amb, id)).toBeNull();
    expect((await transportReadyPoIds(db, amb, [id])).size).toBe(0);
  });
});
