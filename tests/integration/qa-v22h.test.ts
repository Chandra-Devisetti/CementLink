import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { eq, sql } from "drizzle-orm";

const state = { headers: new Headers(), cookies: new Map<string, string>() };
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ get: (n: string) => (state.cookies.has(n) ? { name: n, value: state.cookies.get(n) } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

const APP = "http://localhost:3000";
const dir = mkdtempSync(path.join(tmpdir(), "cl-qa22h-"));
process.env.DATABASE_URL = `file:${path.join(dir, "h.db")}`;
process.env.APP_URL = APP;
process.env.ACTION_MAX_PER_MIN = "5000";
process.env.PAYMENT_GATEWAY = "fake";
process.env.E2E = "1";
delete process.env.VERCEL;
delete process.env.RAZORPAY_WEBHOOK_SECRET;

type Ctx = { params: Promise<{ id: string }> };
type Route = (req: Request, ctx?: Ctx) => Promise<Response>;
let db: ReturnType<typeof import("@/server/db/client").getDb>;
let schema: typeof import("@/server/db/schema");
let svc: typeof import("@/server/services/users");
let sess: typeof import("@/server/auth/session");
let sig: typeof import("@/server/payments/signature");
let gw: typeof import("@/server/payments/gateway");
let R: Record<string, Route>;

type Role = "CUSTOMER" | "DISTRIBUTOR" | "PROVIDER";
type U = { id: string };
let n = 0;
async function mk(role: Role, name: string) {
  n += 1;
  const u = await svc.registerUser(db, { name, email: `u${n}-${name.toLowerCase()}@x.com`, password: "password123", role, phone: "9876543210", businessName: `${name} Biz`, city: "Pune" } as never);
  await db.update(schema.users).set({ status: "ACTIVE" }).where(eq(schema.users.id, u.id));
  return u;
}
const as = async (u: U) => { state.cookies.set("cl_session", (await sess.createSession(db, u.id, 1)).token); };
const call = (r: string, p: string, method: "GET" | "POST", body?: unknown, id?: string) =>
  R[r](new Request(`${APP}${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), id ? { params: Promise.resolve({ id }) } : undefined);
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

let giri: U, ramu: U, anjani: U;
let seq = 0;
/** A DELIVERED order for ramu/giri, 10 t, delivered now. */
async function deliveredOrder(customer = ramu, distributor = giri, status = "DELIVERED"): Promise<string> {
  seq += 1;
  const id = `ord-${seq}-${Math.random().toString(16).slice(2, 8)}`;
  const now = Date.now();
  await db.run(sql`INSERT INTO orders (id, customer_id, distributor_id, qty_kg, address, city, pincode, needed_by, status, delivered_at, created_at, updated_at)
    VALUES (${id}, ${customer.id}, ${distributor.id}, 10000, 'Addr', 'Pune', '411001', ${today()}, ${status}, ${now}, ${now}, ${now})`);
  return id;
}
const body = (extra: Record<string, unknown> = {}) => ({ invoiceNo: `inv-${++seq}`, invoiceDate: today(), ratePerTonne: "6500", ...extra });
async function invoiceFor(orderId: string, request = true, distributor: U = giri): Promise<string> {
  await as(distributor);
  const r = await call("invoice", `/api/orders/${orderId}/invoice`, "POST", body(), orderId);
  const id = ((await r.json()) as { data: { id: string } }).data.id;
  if (request) await call("request", `/api/customer-invoices/${id}/payment-request`, "POST", undefined, id);
  return id;
}
const q = async <T,>(query: ReturnType<typeof sql>) => (await db.all<T>(query));
const invStatus = async (id: string) => (await q<{ status: string }>(sql`SELECT status FROM customer_invoices WHERE id = ${id}`))[0].status;
const ordStatus = async (id: string) => (await q<{ status: string }>(sql`SELECT status FROM orders WHERE id = ${id}`))[0].status;

let evSeq = 0;
function webhook(event: string, rzpOrder: string, o: { amount: number; paymentId?: string; eventId?: string; secret?: string; currency?: string; badSig?: boolean }) {
  const raw = JSON.stringify({ event, payload: { payment: { entity: { id: o.paymentId ?? "pay_A", order_id: rzpOrder, amount: o.amount, currency: o.currency ?? "INR", status: "captured", error_description: "card declined" } } } });
  const signature = o.badSig ? "0".repeat(64) : sig.hmacHex(o.secret ?? sig.FAKE_WEBHOOK_SECRET, raw);
  evSeq += 1;
  return R.webhook(new Request(`${APP}/api/webhooks/razorpay`, { method: "POST", body: raw, headers: { "x-razorpay-signature": signature, "x-razorpay-event-id": o.eventId ?? `evt_${evSeq}` } }));
}
async function startPayment(invoiceId: string, customer = ramu) {
  await as(customer);
  const r = await call("payOrder", "/api/payments/order", "POST", { customerInvoiceId: invoiceId });
  return { status: r.status, ...(((await r.json()) as { data?: { paymentId: string; razorpayOrderId: string; amountPaise: number } }).data ?? ({} as never)) };
}

beforeAll(async () => {
  db = (await import("@/server/db/client")).getDb();
  schema = await import("@/server/db/schema");
  svc = await import("@/server/services/users");
  sess = await import("@/server/auth/session");
  sig = await import("@/server/payments/signature");
  gw = await import("@/server/payments/gateway");
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle") });
  R = {
    invoice: (await import("@/app/api/orders/[id]/invoice/route")).POST as unknown as Route,
    request: (await import("@/app/api/customer-invoices/[id]/payment-request/route")).POST as unknown as Route,
    pay: (await import("@/app/api/customer-invoices/[id]/payments/route")).POST as unknown as Route,
    list: (await import("@/app/api/customer-payments/route")).GET as unknown as Route,
    payOrder: (await import("@/app/api/payments/order/route")).POST as unknown as Route,
    webhook: (await import("@/app/api/webhooks/razorpay/route")).POST as unknown as Route,
    balances: (await import("@/app/api/balances/route")).GET as unknown as Route,
  };
  state.headers = new Headers({ origin: APP });
  giri = await mk("DISTRIBUTOR", "Giri");
  ramu = await mk("CUSTOMER", "Ramu");
  anjani = await mk("PROVIDER", "Anjani");
});
afterAll(() => { gw.setGatewayForTests(undefined); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { state.headers = new Headers({ origin: APP }); });

const AMOUNT = 6_500_000; // 10 t x Rs 6500
const pay = (id: string, over: Record<string, unknown> = {}) => call("pay", `/api/customer-invoices/${id}/payments`, "POST", { amount: "1000", paidOn: today(), mode: "UPI", ...over }, id);
const manualSum = async (id: string) => Number((await q<{ s: number }>(sql`SELECT COALESCE(SUM(amount_paise),0) AS s FROM customer_payments WHERE customer_invoice_id = ${id}`))[0].s);


describe("QA V22h edge cases", () => {
  it("bad amounts never 5xx and never write", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    for (const amount of ["-5", "0", "0.00", "", "  ", "1e3", "5,000", "1.234", "NaN", "Infinity", "0x10", "999999999999", "1000000000000", "-0.01", "1 000"]) {
      const s = (await pay(inv, { amount })).status;
      expect(s, amount).toBeGreaterThanOrEqual(400);
      expect(s, amount).toBeLessThan(500);
    }
    for (const amount of [5, null, [], {}, true]) expect((await pay(inv, { amount })).status).toBe(400);
    expect(await manualSum(inv)).toBe(0);
  });

  it("date window: invoice date allowed, day before invoice date 422, future 400, junk dates 400", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    const yesterday = new Date(Date.parse(`${today()}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.parse(`${today()}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    expect((await pay(inv, { paidOn: yesterday })).status).toBe(422);
    expect((await pay(inv, { paidOn: tomorrow })).status).toBe(400);
    for (const d of ["2026-02-30", "", "12/09/2026", "2026-13-01", "today", null]) expect((await pay(inv, { paidOn: d })).status, String(d)).toBe(400);
    expect(await manualSum(inv)).toBe(0);
    expect((await pay(inv, { paidOn: today() })).status).toBe(201);
  });

  it("reference: 64 chars ok, 65 or control chars 400", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    expect((await pay(inv, { reference: "x".repeat(65) })).status).toBe(400);
    expect((await pay(inv, { reference: "a\u0000b" })).status).toBe(400);
    expect((await pay(inv, { reference: "x".repeat(64), amount: "1" })).status).toBe(201);
  });

  it("revoked / pending customer with a live session cannot pay; nothing written", async () => {
    const c = await mk("CUSTOMER", "Revo");
    const o = await deliveredOrder(c);
    const inv = await invoiceFor(o);
    await as(c);
    await db.update(schema.users).set({ status: "REJECTED" }).where(eq(schema.users.id, c.id));
    const r = await pay(inv);
    expect([401, 403]).toContain(r.status);
    await db.update(schema.users).set({ status: "PENDING" }).where(eq(schema.users.id, c.id));
    expect([401, 403]).toContain((await pay(inv)).status);
    expect(await manualSum(inv)).toBe(0);
    // service level too (actor row stale): activeUser guard in the batch
    const svcPay = await import("@/server/services/customer-payments");
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, c.id));
    await expect(svcPay.createCustomerPayment(db, row, inv, { amountPaise: 100, paidOn: today(), mode: "UPI", reference: null })).rejects.toBeTruthy();
    expect(await manualSum(inv)).toBe(0);
  });

  it("PAID invoice: further payment 422, state unchanged; bad / unknown invoice id 4xx", async () => {
    const o = await deliveredOrder();
    const inv = await invoiceFor(o);
    await as(ramu);
    expect((await pay(inv, { amount: "65000" })).status).toBe(201);
    const r = await pay(inv, { amount: "1" });
    expect(r.status).toBe(422);
    expect(await invStatus(inv)).toBe("PAID");
    expect(await ordStatus(o)).toBe("PAID");
    const s1 = (await pay("not-a-uuid")).status;
    expect(s1).toBeGreaterThanOrEqual(400); expect(s1).toBeLessThan(500);
    expect((await pay("0190aaaa-0000-7000-8000-000000000000")).status).toBe(404);
  });

  it("anonymous 401; GET list for provider 403", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    state.cookies.delete("cl_session");
    expect((await pay(inv)).status).toBe(401);
    await as(anjani);
    expect((await call("list", "/api/customer-payments", "GET")).status).toBe(403);
  });

  it("double submit in parallel (same full amount): exactly one 201, invoice PAID once, sum == invoice", async () => {
    const o = await deliveredOrder();
    const inv = await invoiceFor(o);
    await as(ramu);
    const rs = await Promise.all([pay(inv, { amount: "65000" }), pay(inv, { amount: "65000" }), pay(inv, { amount: "65000" })]);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 201)) expect([409, 422]).toContain(r.status);
    expect(await manualSum(inv)).toBe(AMOUNT);
    expect(await ordStatus(o)).toBe("PAID");
  });

  it("late capture after a full manual payment: payment never PAID, invoice PAID once, replay stays flagged", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    await as(ramu);
    expect((await pay(inv, { amount: "65000" })).status).toBe(201);
    for (const evt of ["evt_late_1", "evt_late_1", "evt_late_2"]) expect((await webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT, eventId: evt })).status).toBe(200);
    const rows = await q<{ status: string }>(sql`SELECT status FROM payments WHERE customer_invoice_id = ${inv}`);
    expect(rows.filter((r) => r.status === "PAID")).toHaveLength(0);
    expect(await invStatus(inv)).toBe("PAID");
    expect(await manualSum(inv)).toBe(AMOUNT);
  });

  it("race: webhook capture vs manual full payment never yields manual + online both counted", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    await as(ramu);
    await Promise.all([webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT }), pay(inv, { amount: "65000" })]);
    const online = (await q<{ n: number }>(sql`SELECT COALESCE(SUM(amount_paise),0) AS n FROM payments WHERE customer_invoice_id = ${inv} AND status = 'PAID'`))[0].n;
    expect(Number(online) + (await manualSum(inv))).toBeLessThanOrEqual(AMOUNT);
    expect(await invStatus(inv)).toBe("PAID");
  });

  it("receivable for a fresh distributor is exact after one partial manual payment", async () => {
    const d = await mk("DISTRIBUTOR", "Dee");
    const c = await mk("CUSTOMER", "Cee");
    const inv = await invoiceFor(await deliveredOrder(c, d), true, d);
    await as(c);
    expect((await pay(inv, { amount: "20000" })).status).toBe(201);
    await as(d);
    const b = (await (await call("balances", "/api/balances", "GET")).json()) as { data: { receivable: { invoicedPaise: number; paidPaise: number; toReceivePaise: number } } };
    expect(b.data.receivable).toMatchObject({ invoicedPaise: AMOUNT, paidPaise: 2_000_000, toReceivePaise: 4_500_000 });
    const l = (await (await call("list", "/api/customer-payments", "GET")).json()) as { data: Array<{ amountPaise: number; counterparty: string }> };
    expect(l.data).toHaveLength(1);
    expect(l.data[0].amountPaise).toBe(2_000_000);
    expect(JSON.stringify(l)).not.toMatch(/@x\.com|password/i);
    await as(giri);
    expect(JSON.stringify(await (await call("list", "/api/customer-payments", "GET")).json())).not.toContain(inv);
  });

  it("ISSUED invoice: 409 PAYMENT_NOT_REQUESTED, not listed in Invoices to pay, nothing written; payable after the request", async () => {
    const svcPay = await import("@/server/services/customer-payments");
    const o = await deliveredOrder();
    const inv = await invoiceFor(o, false);
    await as(ramu);
    const r = await pay(inv, { amount: "100" });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code?: string }).code).toBe("PAYMENT_NOT_REQUESTED");
    expect(await manualSum(inv)).toBe(0);
    expect(await invStatus(inv)).toBe("ISSUED");
    const [ramuRow] = await db.select().from(schema.users).where(eq(schema.users.id, ramu.id));
    expect((await svcPay.listInvoicesToPay(db, ramuRow)).map((x) => x.id)).not.toContain(inv);
    // even a full-amount, bad-date or overpay attempt on ISSUED stays a non-422-success (never writes)
    for (const body of [{ amount: "65000" }, { amount: "999999" }, { paidOn: "2000-01-01" }]) expect((await pay(inv, body)).status).toBeGreaterThanOrEqual(400);
    expect(await manualSum(inv)).toBe(0);
    await as(giri);
    expect((await call("request", `/api/customer-invoices/${inv}/payment-request`, "POST", undefined, inv)).status).toBeLessThan(300);
    await as(ramu);
    expect((await svcPay.listInvoicesToPay(db, ramuRow)).map((x) => x.id)).toContain(inv);
    expect((await pay(inv, { amount: "100" })).status).toBe(201);
  });

  it("PAID invoice still 422 (not 409)", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    await pay(inv, { amount: "65000" });
    expect((await pay(inv, { amount: "1" })).status).toBe(422);
  });

  it("manual payment closes open CREATED online attempts as FAILED manual_payment_recorded; late capture NEEDS_REFUND, never PAID", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    await as(ramu);
    expect((await pay(inv, { amount: "100" })).status).toBe(201);
    const [a] = await q<{ status: string; failure_reason: string | null }>(sql`SELECT status, failure_reason FROM payments WHERE id = ${s.paymentId}`);
    expect(a).toEqual({ status: "FAILED", failure_reason: "manual_payment_recorded" });
    await webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT });
    const [b] = await q<{ status: string; failure_reason: string | null }>(sql`SELECT status, failure_reason FROM payments WHERE id = ${s.paymentId}`);
    expect(b.status).not.toBe("PAID");
    expect(b.failure_reason).toMatch(/^NEEDS_REFUND:/);
    expect(b.failure_reason).toContain("manual_payment_exists");
    expect(await invStatus(inv)).toBe("PAYMENT_REQUESTED");
    // another invoice's open attempt is untouched
    const inv2 = await invoiceFor(await deliveredOrder());
    const s2 = await startPayment(inv2);
    await as(ramu);
    await pay(inv, { amount: "100" });
    const [c] = await q<{ status: string }>(sql`SELECT status FROM payments WHERE id = ${s2.paymentId}`);
    expect(c.status).toBe("CREATED");
  });

  it("distributor receipts carry the entered paidOn date", async () => {
    const d = await mk("DISTRIBUTOR", "Dex");
    const c = await mk("CUSTOMER", "Cex");
    const inv = await invoiceFor(await deliveredOrder(c, d), true, d);
    await as(c);
    expect((await pay(inv, { amount: "1000" })).status).toBe(201);
    await as(d);
    const l = (await (await call("list", "/api/customer-payments", "GET")).json()) as { data: Array<{ paidOn: string; createdAt: number }> };
    expect(l.data[0].paidOn).toBe(today());
  });
});
