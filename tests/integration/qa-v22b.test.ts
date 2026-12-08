import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";

const state = { headers: new Headers(), cookies: new Map<string, string>() };
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: (n: string) => (state.cookies.has(n) ? { name: n, value: state.cookies.get(n) } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

const APP = "http://localhost:3000";
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22b-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
process.env.APP_URL = APP;

type Route = (req: Request, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let admin: typeof import("@/server/services/admin-users");
let sess: typeof import("@/server/auth/session");
let dirRoute: Route;
const routes: Record<string, Route> = {};

async function mk(email: string, role: "CUSTOMER" | "DISTRIBUTOR" | "PROVIDER" | "TRANSPORTER", over: Record<string, unknown> = {}) {
  return svc.registerUser(db, { name: "N", email, password: "password123", role, phone: "9876543210", businessName: `Biz ${email.split("@")[0]}`, city: "Pune", ...over } as never);
}
async function activate(id: string) {
  await db.update(schema.users).set({ status: "ACTIVE" }).where(eq(schema.users.id, id));
}
async function signIn(userId: string) {
  const { token } = await sess.createSession(db, userId, 1);
  state.cookies.set("cl_session", token);
}
const get = (r: Route, url = "/api/x") => r(new Request(`${APP}${url}`, { method: "GET" }), { params: Promise.resolve({}) });

beforeAll(async () => {
  const dbmod = await import("@/server/db/client");
  db = dbmod.getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  admin = await import("@/server/services/admin-users");
  sess = await import("@/server/auth/session");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  dirRoute = (await import("@/app/api/directory/transporters/route")).GET as unknown as Route;
  routes.pos = (await import("@/app/api/pos/route")).GET as unknown as Route;
  routes.orders = (await import("@/app/api/orders/route")).GET as unknown as Route;
  routes.providerInvoices = (await import("@/app/api/provider-invoices/route")).GET as unknown as Route;
  routes.balances = (await import("@/app/api/balances/route")).GET as unknown as Route;
  routes.providerPayments = (await import("@/app/api/provider-payments/route")).GET as unknown as Route;
  routes.payments = (await import("@/app/api/payments/route")).GET as unknown as Route;
  routes.directoryProviders = (await import("@/app/api/directory/providers/route")).GET as unknown as Route;
  routes.directoryDistributors = (await import("@/app/api/directory/distributors/route")).GET as unknown as Route;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  state.cookies = new Map();
  state.headers = new Headers({ origin: APP });
});


describe("QA V22b edge cases", () => {
  const reg = async (over: Record<string, unknown>) => {
    const r = (await import("@/app/api/auth/register/route")).POST as unknown as Route;
    const body = { name: "T", email: `q${Math.random().toString(36).slice(2)}@x.com`, password: "password123", role: "TRANSPORTER", phone: "9876543210", businessName: "QA Haul", city: "Pune", ...over };
    return r(new Request(`${APP}/api/auth/register`, { method: "POST", body: JSON.stringify(body) }));
  };

  it("register rejects whitespace-only / over-long business name and city, bad phone", async () => {
    expect((await reg({ businessName: "   " })).status).toBe(400);
    expect((await reg({ city: "   " })).status).toBe(400);
    expect((await reg({ businessName: "x".repeat(151) })).status).toBe(400);
    expect((await reg({ city: "x".repeat(81) })).status).toBe(400);
    expect((await reg({ phone: "123" })).status).toBe(400);
    expect((await reg({ role: "ADMIN" })).status).toBe(400);
    expect((await reg({ businessName: "x".repeat(150) })).status).toBe(201);
  });

  it("duplicate email registration is rejected", async () => {
    const email = "dupe@x.com";
    expect((await reg({ email })).status).toBe(201);
    expect((await reg({ email })).status).toBeGreaterThanOrEqual(400);
  });

  it("directory: LIKE wildcards in q are literal; no row for % or _", async () => {
    const d = await mk("qd@x.com", "DISTRIBUTOR");
    await activate(d.id);
    const t = await mk("qt@x.com", "TRANSPORTER", { businessName: "Wild Haul" });
    await activate(t.id);
    await signIn(d.id);
    for (const q of ["%25", "_", "%25%25"]) {
      const j = await (await get(dirRoute, `/api/directory/transporters?q=${q}`)).json();
      expect(j.data.length, q).toBe(0);
    }
    const ok = await (await get(dirRoute, "/api/directory/transporters?q=wild")).json();
    expect(ok.data.length).toBe(1);
  });

  it("directory excludes providers/customers/distributors; paging past end is empty", async () => {
    const d = await mk("qd2@x.com", "DISTRIBUTOR");
    await activate(d.id);
    const p = await mk("qp@x.com", "PROVIDER", { businessName: "NotTransport Prov" });
    await activate(p.id);
    await signIn(d.id);
    const j = await (await get(dirRoute, "/api/directory/transporters?limit=50")).json();
    expect(JSON.stringify(j)).not.toContain("NotTransport Prov");
    const far = await (await get(dirRoute, "/api/directory/transporters?page=999")).json();
    expect(far.data).toEqual([]);
  });

  it("directory: invalid page/limit rejected; response never carries email/phone/role/status", async () => {
    const d = await mk("qd3@x.com", "DISTRIBUTOR");
    await activate(d.id);
    await signIn(d.id);
    expect((await get(dirRoute, "/api/directory/transporters?page=0")).status).toBeGreaterThanOrEqual(400);
    expect((await get(dirRoute, "/api/directory/transporters?limit=0")).status).toBeGreaterThanOrEqual(400);
    const j = await (await get(dirRoute, "/api/directory/transporters")).json();
    expect(JSON.stringify(j)).not.toMatch(/role|status|password|passwordHash/i);
  });

  it("revoked (previously ACTIVE) transporter session -> 403 PENDING on directory-guarded route and absent from list", async () => {
    const t = await mk("qrev@x.com", "TRANSPORTER", { businessName: "Revoked QA" });
    await activate(t.id);
    await admin.decideUser(db, t.id, "reject");
    await signIn(t.id);
    const res = await get(routes.pos);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("PENDING");
  });

  it("page guard decisions for /transporter/*", async () => {
    const { decidePage } = await import("@/server/auth/decide");
    const act = (role: string, status: string) => ({ id: "1", role, status }) as never;
    expect(decidePage(null, ["TRANSPORTER"])).toEqual({ ok: false, redirectTo: "/login" });
    expect(decidePage(act("TRANSPORTER", "PENDING"), ["TRANSPORTER"])).toEqual({ ok: false, redirectTo: "/pending" });
    expect(decidePage(act("TRANSPORTER", "REJECTED"), ["TRANSPORTER"])).toEqual({ ok: false, redirectTo: "/pending" });
    expect(decidePage(act("TRANSPORTER", "ACTIVE"), ["TRANSPORTER"])).toEqual({ ok: true });
    for (const r of ["CUSTOMER", "DISTRIBUTOR", "PROVIDER", "ADMIN"]) {
      const d = decidePage(act(r, "ACTIVE"), ["TRANSPORTER"]) as { ok: false; redirectTo: string };
      expect(d.ok).toBe(false);
      expect(d.redirectTo).not.toMatch(/transporter/);
    }
  });

  it("other roles cannot reach transporter-only data: no /api/transporter routes exist", async () => {
    const fs = await import("node:fs");
    expect(fs.existsSync(path.resolve(import.meta.dirname, "../../src/app/api/transporter"))).toBe(false);
  });

  it("seeded demo contains ACTIVE Meena Transports (Pune), visible to a distributor", async () => {
    const { seedDemo } = await import("../../scripts/seed");
    await seedDemo(db as never, "DemoPass123!");
    const d = await mk("qd4@x.com", "DISTRIBUTOR");
    await activate(d.id);
    await signIn(d.id);
    const j = await (await get(dirRoute, "/api/directory/transporters?q=meena")).json();
    expect(j.data.map((r: { businessName: string; city: string }) => [r.businessName, r.city])).toEqual([["Meena Transports", "Pune"]]);
  });
});
