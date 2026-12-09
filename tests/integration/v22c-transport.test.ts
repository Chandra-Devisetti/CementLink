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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22c-"));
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

describe("create", () => {
  it("happy path: 201, REQUESTED v0, PO untouched, vehicle normalised", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const res = await call("create", "POST", body(meena.id), p);
    expect(res.status).toBe(201);
    const [r] = await rows(p);
    expect(r).toMatchObject({ status: "REQUESTED", version: 0 });
    const [veh] = await db.all<{ vehicle_no: string }>(sql`SELECT vehicle_no FROM transport_requests WHERE po_id = ${p}`);
    expect(veh.vehicle_no).toBe("TS09AB1234");
    const [pv] = await db.all<{ version: number; status: string }>(sql`SELECT version, status FROM purchase_orders WHERE id = ${p}`);
    expect(pv).toEqual({ version: 0, status: "ACCEPTED" });
  });
  it("wrong PO state -> 409 INVALID_STATE; dispatched -> ALREADY_DISPATCHED; draft/other distributor -> 404", async () => {
    await as(giri);
    for (const s of ["PLACED", "REJECTED"]) {
      const res = await call("create", "POST", body(meena.id), await po(giri.id, anjani.id, s));
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
    for (const s of ["DISPATCHED", "INVOICED", "PAID"]) {
      const res = await call("create", "POST", body(meena.id), await po(giri.id, anjani.id, s));
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("ALREADY_DISPATCHED");
    }
    expect((await call("create", "POST", body(meena.id), await po(giri.id, anjani.id, "DRAFT"))).status).toBe(404);
    const foreign = await po(other.id, anjani.id);
    expect((await call("create", "POST", body(meena.id), foreign)).status).toBe(404);
    expect((await call("create", "POST", body(meena.id), "no-such-po")).status).toBe(404);
    expect(await rows(foreign)).toHaveLength(0);
  });
  it("second open request -> 409 TRANSPORT_OPEN, also while ACCEPTED", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(201);
    const res = await call("create", "POST", body(meena.id), p);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("TRANSPORT_OPEN");
    await db.run(sql`UPDATE transport_requests SET status = 'ACCEPTED' WHERE po_id = ${p}`);
    expect((await (await call("create", "POST", body(meena.id), p)).json()).code).toBe("TRANSPORT_OPEN");
  });
  it("two overlapping creates (single libsql connection, serialized) -> exactly one row", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const [a, b] = await Promise.all([call("create", "POST", body(meena.id), p), call("create", "POST", body(meena.id, { vehicleNo: "MH12AB9999" }), p)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await rows(p)).toHaveLength(1);
  });
  it("pending, revoked, non-transporter and unknown transporter -> 422 TRANSPORTER_UNAVAILABLE", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const pending = await mk("TRANSPORTER", "Pend", "PENDING");
    const revoked = await mk("TRANSPORTER", "Rev", "REJECTED");
    for (const id of [pending.id, revoked.id, anjani.id, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"]) {
      const res = await call("create", "POST", body(id), p);
      expect(res.status).toBe(422);
      expect((await res.json()).code).toBe("TRANSPORTER_UNAVAILABLE");
    }
    expect(await rows(p)).toHaveLength(0);
  });
  it("past pickup -> 422 INVALID_DATE; today ok; invalid input -> 400 VALIDATION", async () => {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const past = await call("create", "POST", body(meena.id, { pickupDate: days(-1) }), p);
    expect(past.status).toBe(422);
    expect((await past.json()).code).toBe("INVALID_DATE");
    const far = await call("create", "POST", body(meena.id, { pickupDate: days(91) }), p);
    expect(far.status).toBe(422);
    expect((await far.json()).code).toBe("INVALID_DATE");
    const bad = await call("create", "POST", body(meena.id, { pickupDate: "2026-99-99" }), p);
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe("VALIDATION");
    expect((await call("create", "POST", body(meena.id, { driverPhone: "123" }), p)).status).toBe(400);
    expect((await call("create", "POST", { ...body(meena.id), extra: 1 }, p)).status).toBe(400);
    expect((await call("create", "POST", body(meena.id, { pickupDate: days(0) }), p)).status).toBe(201);
    const p2 = await po(giri.id, anjani.id);
    expect((await call("create", "POST", body(meena.id, { pickupDate: days(90) }), p2)).status).toBe(201);
  });
  it("roles: customer/provider/transporter 403, anonymous 401, bad origin 403", async () => {
    const p = await po(giri.id, anjani.id);
    for (const u of [ramu, anjani, meena]) {
      await as(u);
      expect((await call("create", "POST", body(meena.id), p)).status).toBe(403);
    }
    state.cookies = new Map();
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(401);
    await as(giri);
    state.headers = new Headers({ origin: "http://evil.example" });
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(403);
  });
  it("revoked distributor cannot create (service-level)", async () => {
    const svcMod = await import("@/server/services/transport-requests");
    const p = await po(giri.id, anjani.id);
    const dead = await mk("DISTRIBUTOR", "Dead", "REJECTED");
    const dp = await po(dead.id, anjani.id);
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, dead.id));
    await expect(svcMod.createTransportRequest(db, row, dp, { ...body(meena.id), vehicleNo: "TS09AB1234", note: null } as never)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await rows(dp)).toHaveLength(0);
    expect(await rows(p)).toHaveLength(0);
  });
});

describe("edit and cancel", () => {
  async function fresh() {
    const p = await po(giri.id, anjani.id);
    await as(giri);
    const created = await (await call("create", "POST", body(meena.id), p)).json();
    return { p, id: created.data.id as string };
  }
  it("edit changes only sent fields and bumps version; PO version unchanged", async () => {
    const { p, id } = await fresh();
    const res = await call("edit", "PATCH", { version: 0, driverName: "Suresh", note: "Gate 2" }, id);
    expect(res.status).toBe(200);
    expect((await res.json()).data.version).toBe(1);
    const [r] = await db.all<{ driver_name: string; vehicle_no: string; note: string; version: number }>(sql`SELECT driver_name, vehicle_no, note, version FROM transport_requests WHERE id = ${id}`);
    expect(r).toEqual({ driver_name: "Suresh", vehicle_no: "TS09AB1234", note: "Gate 2", version: 1 });
    const [pv] = await db.all<{ version: number }>(sql`SELECT version FROM purchase_orders WHERE id = ${p}`);
    expect(pv.version).toBe(0);
    expect((await call("edit", "PATCH", { version: 1, note: null }, id)).status).toBe(200);
  });
  it("stale version -> 409 STALE; empty edit and transporter change -> 400", async () => {
    const { id } = await fresh();
    expect((await call("edit", "PATCH", { version: 0, driverName: "A1" }, id)).status).toBe(200);
    const stale = await call("edit", "PATCH", { version: 0, driverName: "Bb" }, id);
    expect(stale.status).toBe(409);
    expect((await stale.json()).code).toBe("STALE");
    expect((await call("edit", "PATCH", { version: 1 }, id)).status).toBe(400);
    expect((await call("edit", "PATCH", { version: 1, transporterId: meena.id }, id)).status).toBe(400);
    expect((await call("edit", "PATCH", { version: 1, pickupDate: days(-2) }, id)).status).toBe(422);
  });
  it("edit/cancel on non-REQUESTED -> 409 INVALID_STATE; other distributor 404", async () => {
    const { id } = await fresh();
    await db.run(sql`UPDATE transport_requests SET status = 'ACCEPTED' WHERE id = ${id}`);
    for (const [r, b] of [["edit", { version: 0, driverName: "Zed" }], ["cancel", { version: 0 }]] as const) {
      const res = await call(r, r === "edit" ? "PATCH" : "POST", b, id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("INVALID_STATE");
    }
    await as(other);
    expect((await call("edit", "PATCH", { version: 0, driverName: "Zed" }, id)).status).toBe(404);
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(404);
    expect((await call("get", "GET", undefined, id)).status).toBe(404);
    expect((await call("get", "GET", undefined, "not-a-uuid")).status).toBe(400);
  });
  it("cancel -> CANCELLED, re-request allowed, stale cancel 409, double cancel INVALID_STATE", async () => {
    const { p, id } = await fresh();
    expect((await call("cancel", "POST", { version: 5 }, id)).status).toBe(409);
    expect((await call("cancel", "POST", { version: 0 }, id)).status).toBe(200);
    const [c] = await db.all<{ status: string; cancelled_at: number | null }>(sql`SELECT status, cancelled_at FROM transport_requests WHERE id = ${id}`);
    expect(c.status).toBe("CANCELLED");
    expect(c.cancelled_at).not.toBeNull();
    expect((await (await call("cancel", "POST", { version: 1 }, id)).json()).code).toBe("INVALID_STATE");
    expect((await call("create", "POST", body(meena.id), p)).status).toBe(201);
    expect((await rows(p)).map((r) => r.status)).toEqual(["CANCELLED", "REQUESTED"]);
  });
  it("edit vs cancel race: exactly one wins", async () => {
    const { id } = await fresh();
    const [a, b] = await Promise.all([call("edit", "PATCH", { version: 0, driverName: "Race" }, id), call("cancel", "POST", { version: 0 }, id)]);
    const sts = [a.status, b.status];
    expect(sts.filter((s) => s === 200)).toHaveLength(1);
    const loser = a.status === 200 ? b : a;
    expect(loser.status).toBe(409);
    expect(["STALE", "INVALID_STATE"]).toContain((await loser.json()).code);
    const [row] = await db.all<{ status: string; version: number; driver_name: string }>(sql`SELECT status, version, driver_name FROM transport_requests WHERE id = ${id}`);
    expect(row.version).toBe(1);
    expect(a.status === 200 ? row.driver_name : row.status).toBe(a.status === 200 ? "Race" : "CANCELLED");
  });
});

describe("views", () => {
  it("list is scoped to own requests, filterable by status; transporter and others are denied", async () => {
    const p = await po(giri.id, anjani.id);
    const { id } = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    await as(giri);
    const all = await (await call("list", "GET")).json();
    expect(all.data.some((r: { id: string }) => r.id === id)).toBe(true);
    expect(all.data.find((r: { id: string }) => r.id === id)).toMatchObject({ transporterName: "Meena Biz", status: "REQUESTED" });
    expect((await (await call("list", "GET")).json()).meta.total).toBeGreaterThan(0);
    await as(other);
    expect((await (await call("list", "GET")).json()).data.some((r: { id: string }) => r.id === id)).toBe(false);
    await as(ramu); // V22d: the transporter now has its own projection; customers stay denied
    expect((await call("list", "GET")).status).toBe(403);
    expect((await call("get", "GET", undefined, id)).status).toBe(403);
  });
  it("transportForPos returns the newest request", async () => {
    const { transportForPos } = await import("@/server/services/transport-views");
    const p = await po(giri.id, anjani.id);
    const first = await arrangeTransport(db, { poId: p, transporterId: meena.id, now: Date.now() - 5000, accept: false });
    await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED' WHERE id = ${first.id}`);
    const second = await arrangeTransport(db, { poId: p, transporterId: meena.id, accept: false });
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, giri.id));
    expect((await transportForPos(db, row, p))?.id).toBe(second.id);
    const [o] = await db.select().from(schema.users).where(eq(schema.users.id, other.id));
    expect(await transportForPos(db, o, p)).toBeNull();
  });
});
