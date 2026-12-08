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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22b-"));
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

describe("transporter registration", () => {
  it("creates a PENDING TRANSPORTER with business name, city, phone", async () => {
    const t = await mk("reg@x.com", "TRANSPORTER");
    expect(t.role).toBe("TRANSPORTER");
    expect(t.status).toBe("PENDING");
    expect(t.businessName).toBe("Biz reg");
    expect(t.city).toBe("Pune");
  });

  it("register route: 400 without business name / city, 201 with", async () => {
    const reg = (await import("@/app/api/auth/register/route")).POST as unknown as Route;
    const body = { name: "T", email: "rr@x.com", password: "password123", role: "TRANSPORTER", phone: "9876543210" };
    const bad = await reg(new Request(`${APP}/api/auth/register`, { method: "POST", body: JSON.stringify(body) }));
    expect(bad.status).toBe(400);
    const j = await bad.json();
    expect(j.code).toBe("VALIDATION");
    expect(j.fields.businessName).toBeTruthy();
    expect(j.fields.city).toBeTruthy();
    const ok = await reg(new Request(`${APP}/api/auth/register`, { method: "POST", body: JSON.stringify({ ...body, businessName: "RR Transports", city: "Pune" }) }));
    expect(ok.status).toBe(201);
  });
});

describe("admin approval of transporters", () => {
  it("lists pending transporter, approves, then re-lists as ACTIVE; reject works too", async () => {
    const t = await mk("appr@x.com", "TRANSPORTER");
    const pending = await admin.listUsersByStatus(db, "PENDING");
    expect(pending.rows.some((r) => r.id === t.id && r.role === "TRANSPORTER")).toBe(true);
    expect((await admin.decideUser(db, t.id, "approve")).status).toBe("ACTIVE");
    expect((await admin.decideUser(db, t.id, "reject")).status).toBe("REJECTED");
    expect((await admin.decideUser(db, t.id, "approve")).status).toBe("ACTIVE");
  });
});

describe("transporter directory", () => {
  it("DISTRIBUTOR sees ACTIVE transporters only, with id/businessName/city and nothing else", async () => {
    const d = await mk("dd@x.com", "DISTRIBUTOR");
    await activate(d.id);
    const active = await mk("ta@x.com", "TRANSPORTER", { businessName: "Active Haulers" });
    await activate(active.id);
    await mk("tp@x.com", "TRANSPORTER", { businessName: "Pending Haulers" });
    const rev = await mk("tr@x.com", "TRANSPORTER", { businessName: "Revoked Haulers" });
    await activate(rev.id);
    await admin.decideUser(db, rev.id, "reject");
    await signIn(d.id);
    const res = await get(dirRoute, "/api/directory/transporters");
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.data.map((r: { businessName: string }) => r.businessName);
    expect(names).toContain("Active Haulers");
    expect(names).not.toContain("Pending Haulers");
    expect(names).not.toContain("Revoked Haulers");
    for (const row of body.data) expect(Object.keys(row).sort()).toEqual(["businessName", "city", "id"]);
    expect(JSON.stringify(body)).not.toMatch(/@x\.com|9876543210|email|phone/i);
  });

  it("search, paging caps", async () => {
    const d = await mk("dd2@x.com", "DISTRIBUTOR");
    await activate(d.id);
    await signIn(d.id);
    const own = await mk("own-search@x.com", "TRANSPORTER", { businessName: "Searchable Haulers" });
    await activate(own.id);
    const found = await (await get(dirRoute, "/api/directory/transporters?q=searchable%20haul")).json();
    expect(found.data.length).toBe(1);
    expect((await get(dirRoute, "/api/directory/transporters?limit=51")).status).toBeGreaterThanOrEqual(400);
    expect((await get(dirRoute, "/api/directory/transporters?limit=1")).status).toBe(200);
  });

  it.each(["CUSTOMER", "PROVIDER", "TRANSPORTER"] as const)("%s -> 403 FORBIDDEN", async (role) => {
    const u = await mk(`dir-${role}@x.com`, role);
    await activate(u.id);
    await signIn(u.id);
    const res = await get(dirRoute, "/api/directory/transporters");
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("FORBIDDEN");
  });

  it("pending transporter -> 403 PENDING; anonymous -> 401", async () => {
    expect((await get(dirRoute)).status).toBe(401);
    const t = await mk("pt@x.com", "TRANSPORTER");
    await signIn(t.id);
    const res = await get(dirRoute);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("PENDING");
  });

  it("service layer fails closed for non-distributor actors", async () => {
    const dsvc = await import("@/server/services/directory");
    const t = await mk("svc-t@x.com", "TRANSPORTER");
    await activate(t.id);
    const [actor] = await db.select().from(schema.users).where(eq(schema.users.id, t.id));
    await expect(dsvc.listTransporterDirectory(db, actor, { page: 1, limit: 10 })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(dsvc.listProviderDirectory(db, actor, { page: 1, limit: 10 })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(dsvc.listDistributorDirectory(db, actor, { page: 1, limit: 10 })).rejects.toMatchObject({ httpStatus: 403 });
  });
});

describe("approved transporter is walled off from every money/order API", () => {
  it("403 FORBIDDEN on pos, orders, provider-invoices, provider-payments, balances, payments and the other directories", async () => {
    const t = await mk("wall@x.com", "TRANSPORTER");
    await activate(t.id);
    await signIn(t.id);
    for (const name of Object.keys(routes)) {
      const res = await get(routes[name]);
      expect(res.status, name).toBe(403);
      expect((await res.json()).code, name).toBe("FORBIDDEN");
    }
  });
});

describe("services fail closed for TRANSPORTER", () => {
  const loaders: Record<string, () => Promise<unknown>> = {
    pos: () => import("@/server/services/pos"),
    balances: () => import("@/server/services/balances"),
    "provider-invoices": () => import("@/server/services/provider-invoices"),
    "provider-payments": () => import("@/server/services/provider-payments"),
    combine: () => import("@/server/services/combine"),
    drafts: () => import("@/server/services/drafts"),
    "po-lifecycle": () => import("@/server/services/po-lifecycle"),
    "po-provider": () => import("@/server/services/po-provider"),
    directory: () => import("@/server/services/directory"),
    "customer-invoices": () => import("@/server/services/customer-invoices"),
    links: () => import("@/server/services/links"),
  };
  const entries: Array<[string, string, string, unknown[]]> = [
    ["pos", "listLinkedProviders", "", []],
    ["balances", "getBalances", "", []],
    ["balances", "getReceivable", "", []],
    ["balances", "getProviderDistributorHeader", "", ["d"]],
    ["provider-invoices", "listProviderInvoices", "", [{ page: 1, limit: 5 }]],
    ["provider-invoices", "getPoInvoicing", "", ["po"]],
    ["provider-invoices", "createProviderInvoice", "", ["po", {}]],
    ["provider-payments", "listProviderPayments", "", [{ page: 1, limit: 5 }]],
    ["provider-payments", "listInvoiceBalances", "", []],
    ["provider-payments", "createProviderPayment", "", ["inv", {}]],
    ["combine", "combinePos", "", [{ ids: ["a", "b"] }]],
    ["combine", "splitBack", "", ["po", { itemIds: ["i"] }]],
    ["drafts", "openOrder", "", ["o"]],
    ["drafts", "rejectOrder", "", ["o", "why"]],
    ["drafts", "editPo", "", ["po", { version: 0 }]],
    ["drafts", "editItemQty", "", ["it", { version: 0, qtyKg: 1 }]],
    ["drafts", "splitItem", "", ["it", { version: 0, qtyKg: 1, providerId: null }]],
    ["po-lifecycle", "placePos", "", [{ pos: [] }]],
    ["po-provider", "acceptPo", "", ["po"]],
    ["po-provider", "rejectPo", "", ["po", { reason: "x" }]],
    ["po-provider", "dispatchPo", "", ["po", { dispatchDate: "2026-01-01" }]],
    ["directory", "listDistributorProviders", "", ["d"]],
    ["customer-invoices", "createCustomerInvoice", "", ["o", {}]],
    ["customer-invoices", "requestPayment", "", ["inv"]],
    ["links", "listLinks", "", [{ page: 1, limit: 5 }]],
    ["links", "decideLink", "", ["l", "approve"]],
    ["links", "revokeLink", "", ["l"]],
    ["links", "cancelLink", "", ["l"]],
  ];
  it.each(entries)("%s.%s throws 403 for a TRANSPORTER", async (mod, fn, _unused, args) => {
    const t = await mk(`svc-${mod}-${fn}@x.com`, "TRANSPORTER");
    await activate(t.id);
    const [a] = await db.select().from(schema.users).where(eq(schema.users.id, t.id));
    const m = (await loaders[mod]()) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    await expect(m[fn](db, a, ...args)).rejects.toMatchObject({ httpStatus: 403 });
  });
});
