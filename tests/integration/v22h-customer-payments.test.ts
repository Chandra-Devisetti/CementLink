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
const dir = mkdtempSync(path.join(tmpdir(), "cl-v22h-"));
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

let giri: U, other: U, ramu: U, sita: U, anjani: U;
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
  other = await mk("DISTRIBUTOR", "Other");
  ramu = await mk("CUSTOMER", "Ramu");
  sita = await mk("CUSTOMER", "Sita");
  anjani = await mk("PROVIDER", "Anjani");
});
afterAll(() => { gw.setGatewayForTests(undefined); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { state.headers = new Headers({ origin: APP }); });

const AMOUNT = 6_500_000; // 10 t x Rs 6500
const pay = (id: string, over: Record<string, unknown> = {}) => call("pay", `/api/customer-invoices/${id}/payments`, "POST", { amount: "1000", paidOn: today(), mode: "UPI", ...over }, id);
const manualSum = async (id: string) => Number((await q<{ s: number }>(sql`SELECT COALESCE(SUM(amount_paise),0) AS s FROM customer_payments WHERE customer_invoice_id = ${id}`))[0].s);
const code = async (r: Response) => ((await r.json()) as { code?: string }).code;

describe("POST /api/customer-invoices/:id/payments", () => {
  it("partial payments count immediately; the last one flips invoice and order to PAID", async () => {
    const o = await deliveredOrder();
    const inv = await invoiceFor(o);
    await as(ramu);
    const r1 = await pay(inv, { amount: "30000", reference: "UTR1" });
    expect(r1.status).toBe(201);
    expect(((await r1.json()) as { data: { outstandingPaise: number } }).data.outstandingPaise).toBe(AMOUNT - 3_000_000);
    expect(await invStatus(inv)).toBe("PAYMENT_REQUESTED");
    expect(await ordStatus(o)).toBe("INVOICED");
    const r2 = await pay(inv, { amount: "35000", mode: "CASH" });
    expect(r2.status).toBe(201);
    expect(await invStatus(inv)).toBe("PAID");
    expect(await ordStatus(o)).toBe("PAID");
    expect(await manualSum(inv)).toBe(AMOUNT);
    const [row] = await q<{ paid_at: number | null; customer_id: string; distributor_id: string }>(sql`SELECT ci.paid_at, cp.customer_id, cp.distributor_id FROM customer_invoices ci JOIN customer_payments cp ON cp.customer_invoice_id = ci.id WHERE ci.id = ${inv} LIMIT 1`);
    expect(row).toMatchObject({ customer_id: ramu.id, distributor_id: giri.id });
    expect(row.paid_at).not.toBeNull();
  });

  it("ISSUED invoice (no payment request yet) -> 409 PAYMENT_NOT_REQUESTED, nothing written, not listed under Invoices to pay", async () => {
    const o = await deliveredOrder();
    const inv = await invoiceFor(o, false);
    await as(ramu);
    const r = await pay(inv, { amount: "1000" });
    expect(r.status).toBe(409);
    expect(await code(r)).toBe("PAYMENT_NOT_REQUESTED");
    expect(await manualSum(inv)).toBe(0);
    const { listInvoicesToPay } = await import("@/server/services/customer-payments");
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, ramu.id));
    expect((await listInvoicesToPay(db, user)).map((x) => x.id)).not.toContain(inv);
    await as(giri);
    await call("request", `/api/customer-invoices/${inv}/payment-request`, "POST", undefined, inv);
    expect((await listInvoicesToPay(db, user)).map((x) => x.id)).toContain(inv);
    await as(ramu);
    expect((await pay(inv, { amount: "1000" })).status).toBe(201);
  });

  it("overpay -> 422 AMOUNT_EXCEEDS_OUTSTANDING, nothing written; paid in full -> 422 too", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    const r = await pay(inv, { amount: "65000.01" });
    expect(r.status).toBe(422);
    expect(await code(r)).toBe("AMOUNT_EXCEEDS_OUTSTANDING");
    expect(await manualSum(inv)).toBe(0);
    expect((await pay(inv, { amount: "65000" })).status).toBe(201);
    const again = await pay(inv, { amount: "1" });
    expect(again.status).toBe(422);
    expect(await manualSum(inv)).toBe(AMOUNT);
  });

  it("validates input: date window, amount, mode, extra fields", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    expect((await pay(inv, { paidOn: "2000-01-01" })).status).toBe(422); // before invoice date
    expect((await pay(inv, { paidOn: "2999-01-01" })).status).toBe(400); // future (schema)
    expect((await pay(inv, { amount: "0" })).status).toBe(400);
    expect((await pay(inv, { amount: "abc" })).status).toBe(400);
    expect((await pay(inv, { mode: "BITCOIN" })).status).toBe(400);
    expect((await pay(inv, { customerId: sita.id })).status).toBe(400);
    expect(await manualSum(inv)).toBe(0);
  });

  it("another customer -> 404; distributor and provider -> 403; nothing written", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(sita);
    expect((await pay(inv)).status).toBe(404);
    await as(giri);
    expect((await pay(inv)).status).toBe(403);
    await as(other);
    expect((await pay(inv)).status).toBe(403);
    await as(anjani);
    expect((await pay(inv)).status).toBe(403);
    expect(await manualSum(inv)).toBe(0);
  });

  it("concurrent overpay: two 60% payments -> exactly one wins", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    const rs = await Promise.all([pay(inv, { amount: "39000" }), pay(inv, { amount: "39000" })]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await manualSum(inv)).toBe(3_900_000);
    expect(await invStatus(inv)).not.toBe("PAID");
  });

  it("concurrent exact split: two halves both land and the invoice is PAID once", async () => {
    const o = await deliveredOrder();
    const inv = await invoiceFor(o);
    await as(ramu);
    const rs = await Promise.all([pay(inv, { amount: "32500" }), pay(inv, { amount: "32500" })]);
    expect(rs.map((r) => r.status)).toEqual([201, 201]);
    expect(await invStatus(inv)).toBe("PAID");
    expect(await ordStatus(o)).toBe("PAID");
  });

  it("counts online PAID in the outstanding amount (no manual payment on a webhook-paid invoice)", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    expect((await webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT })).status).toBe(200);
    expect(await invStatus(inv)).toBe("PAID");
    await as(ramu);
    const r = await pay(inv, { amount: "1" });
    expect(r.status).toBe(422);
    expect(await manualSum(inv)).toBe(0);
  });
});

describe("online vs manual", () => {
  it("online order is refused (409) once a manual partial exists", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    expect((await pay(inv, { amount: "100" })).status).toBe(201);
    const r = await call("payOrder", "/api/payments/order", "POST", { customerInvoiceId: inv });
    expect(r.status).toBe(409);
    expect(await q(sql`SELECT 1 FROM payments WHERE customer_invoice_id = ${inv}`)).toHaveLength(0);
  });

  it("a capture arriving after manual payments is flagged NEEDS_REFUND and never marks the payment PAID", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    await as(ramu);
    expect((await pay(inv, { amount: "65000" })).status).toBe(201); // manual pays in full while Checkout is open
    expect(await invStatus(inv)).toBe("PAID");
    const [closed] = await q<{ status: string; failure_reason: string | null }>(sql`SELECT status, failure_reason FROM payments WHERE id = ${s.paymentId}`);
    expect(closed).toEqual({ status: "FAILED", failure_reason: "manual_payment_recorded" }); // open attempt closed in the same batch
    const w = await webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT });
    expect(w.status).toBe(200);
    const [p] = await q<{ status: string; failure_reason: string | null }>(sql`SELECT status, failure_reason FROM payments WHERE id = ${s.paymentId}`);
    expect(p.status).not.toBe("PAID");
    expect(p.failure_reason).toMatch(/^NEEDS_REFUND:/);
  });

  it("a partial manual payment followed by a full capture is flagged, invoice stays unpaid", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    const s = await startPayment(inv);
    await as(ramu);
    expect((await pay(inv, { amount: "100" })).status).toBe(201);
    await webhook("payment.captured", s.razorpayOrderId, { amount: AMOUNT });
    expect(await invStatus(inv)).toBe("PAYMENT_REQUESTED");
    const [p] = await q<{ status: string; failure_reason: string | null }>(sql`SELECT status, failure_reason FROM payments WHERE id = ${s.paymentId}`);
    expect(p.status).not.toBe("PAID");
    expect(p.failure_reason).toMatch(/^NEEDS_REFUND:/);
  });
});

describe("GET /api/customer-payments and receivable", () => {
  it("customer sees own payments only; distributor sees receipts for own customers only; others 403", async () => {
    const mine = await invoiceFor(await deliveredOrder(ramu, giri));
    const hers = await invoiceFor(await deliveredOrder(sita, giri));
    const theirs = await invoiceFor(await deliveredOrder(ramu, other), true, other);
    await as(ramu);
    await pay(mine, { amount: "111", reference: "R-MINE" });
    await pay(theirs, { amount: "222" });
    await as(sita);
    await pay(hers, { amount: "333" });
    type Row = { invoiceId: string; amountPaise: number; counterparty: string; reference: string | null };
    const known = new Set([mine, hers, theirs]);
    const rows = async (u: U) => { await as(u); return ((await (await call("list", "/api/customer-payments?limit=50", "GET")).json()) as { data: Row[] }).data.filter((x) => known.has(x.invoiceId)); };
    const r = await rows(ramu);
    expect(r.map((x) => x.invoiceId).sort()).toEqual([mine, theirs].sort());
    const g = await rows(giri);
    expect(g.map((x) => x.invoiceId).sort()).toEqual([mine, hers].sort());
    expect(g.find((x) => x.invoiceId === mine)).toMatchObject({ amountPaise: 11_100, reference: "R-MINE" });
    const o = await rows(other);
    expect(o.map((x) => x.invoiceId)).toEqual([theirs]);
    await as(anjani);
    expect((await call("list", "/api/customer-payments", "GET")).status).toBe(403);
    const json = JSON.stringify(g);
    expect(json).not.toMatch(/@x\.com|password/i);
  });

  it("receivable counts manual partials as paid", async () => {
    const inv = await invoiceFor(await deliveredOrder());
    await as(ramu);
    await pay(inv, { amount: "1000" });
    await as(giri);
    const [before] = await q<{ n: number }>(sql`SELECT COALESCE(SUM(amount_paise),0) AS n FROM customer_payments WHERE distributor_id = ${giri.id}`);
    const b = (await (await call("balances", "/api/balances", "GET")).json()) as { data: { receivable: { invoicedPaise: number; paidPaise: number; toReceivePaise: number } } };
    const [inv2] = await q<{ t: number; p: number }>(sql`SELECT SUM(amount_paise) AS t, SUM(CASE WHEN status = 'PAID' THEN amount_paise ELSE 0 END) AS p FROM customer_invoices WHERE distributor_id = ${giri.id}`);
    expect(b.data.receivable.invoicedPaise).toBe(Number(inv2.t));
    expect(b.data.receivable.paidPaise).toBe(Number(inv2.p) + Number(before.n) - await paidManualOnPaidInvoices());
    expect(b.data.receivable.toReceivePaise).toBe(b.data.receivable.invoicedPaise - b.data.receivable.paidPaise);
  });
});

async function paidManualOnPaidInvoices(): Promise<number> {
  const [r] = await q<{ n: number }>(sql`SELECT COALESCE(SUM(cp.amount_paise),0) AS n FROM customer_payments cp JOIN customer_invoices ci ON ci.id = cp.customer_invoice_id WHERE ci.status = 'PAID' AND ci.distributor_id = ${giri.id}`);
  return Number(r.n);
}
