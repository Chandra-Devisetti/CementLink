import { sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import { assertRole } from "../auth/assert-role";
import { activeUser } from "../db/fragments";
import { assertSql, guardedBatch, isAssertFailure } from "../db/guard";
import type { User } from "../db/schema";
import { todayIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import type { CreateCustomerPaymentInput } from "@/lib/validation/customer-payments";
import { partyLabel } from "./party-label";

/**
 * V22h: manual customer payments on a customer invoice. Immutable (no update or delete here). They count immediately, no distributor confirmation.
 * Paid = manual payments + the webhook-confirmed online PAID attempt. Money SQL casts binds to INTEGER (libsql binds JS numbers as REAL).
 */

export interface CustomerPaymentView {
  id: string;
  invoiceId: string;
  invoiceNo: string;
  /** Distributor name for the customer, customer name for the distributor. */
  counterparty: string;
  amountPaise: number;
  paidOn: string;
  mode: string;
  reference: string | null;
  createdAt: number;
}

export interface CustomerInvoiceBalanceView {
  id: string;
  orderId: string;
  invoiceNo: string;
  invoiceDate: string;
  counterparty: string;
  amountPaise: number;
  paidPaise: number;
  manualPaidPaise: number;
  outstandingPaise: number;
}

const notRequested = () => new AppError("PAYMENT_NOT_REQUESTED", "The distributor has not requested payment yet", 409);
const exceeds = (left: number) => {
  const m = left === 0 ? "This invoice is already fully paid" : `Only ${formatPaise(left)} is outstanding on this invoice`;
  return new AppError("AMOUNT_EXCEEDS_OUTSTANDING", m, 422, undefined, { amount: m });
};

/** Manual sum for an invoice. `inv` must be a SQL column reference or bound value, never a raw string. */
export const MANUAL_SUM = (inv: SQL) => sql`(SELECT COALESCE(SUM(CAST(cp.amount_paise AS INTEGER)), 0) FROM customer_payments cp WHERE cp.customer_invoice_id = ${inv})`;
/**
 * Manual + online PAID. The online term is defence in depth: the webhook never marks PAID once manual payments exist and manual payments
 * are refused on a PAID invoice, so today the two cannot both be non-zero. The sum still counts both so the cap holds if either rule changes.
 */
const PAID_SUM = (inv: SQL) => sql`(${MANUAL_SUM(inv)} + (SELECT COALESCE(SUM(CAST(op.amount_paise AS INTEGER)), 0) FROM payments op WHERE op.customer_invoice_id = ${inv} AND op.status = 'PAID'))`;

interface OwnInvoice { amount: number; invoice_date: string; status: string; paid: number }
async function readOwn(db: Db, customerId: string, invoiceId: string): Promise<OwnInvoice> {
  const [r] = await db.all<OwnInvoice>(sql`SELECT amount_paise AS amount, invoice_date, status, ${PAID_SUM(sql`customer_invoices.id`)} AS paid
    FROM customer_invoices WHERE id = ${invoiceId} AND customer_id = ${customerId}`);
  if (!r) throw new AppError("NOT_FOUND", "Invoice not found", 404);
  return r;
}

/**
 * Record a payment (C): one guarded batch. Only a PAYMENT_REQUESTED invoice accepts one (the distributor must have asked for payment first).
 * Pre-assert (own PAYMENT_REQUESTED invoice, actor ACTIVE, date window, amount + paid <= invoice amount) -> INSERT ->
 * invoice PAID when paid reaches the amount -> order PAID -> post-assert paid <= amount.
 */
export async function createCustomerPayment(db: Db, actor: User, invoiceId: string, input: CreateCustomerPaymentInput, now = Date.now()): Promise<{ id: string; outstandingPaise: number }> {
  assertRole(actor, "CUSTOMER");
  const { amountPaise, paidOn, mode, reference } = input;
  const inv = await readOwn(db, actor.id, invoiceId);
  if (inv.status === "ISSUED") throw notRequested();
  if (paidOn < inv.invoice_date) throw new AppError("INVALID_DATE", `Date cannot be before the invoice date (${inv.invoice_date})`, 422, undefined, { paidOn: `Cannot be before ${inv.invoice_date}` });
  if (paidOn > todayIst(new Date(now))) throw new AppError("INVALID_DATE", "Date cannot be in the future", 422, undefined, { paidOn: "Cannot be in the future" });
  const left = Math.max(0, Number(inv.amount) - Number(inv.paid));
  if (amountPaise > left || inv.status === "PAID") throw exceeds(inv.status === "PAID" ? 0 : left);

  const id = uuidv7();
  const amt = sql`CAST(${amountPaise} AS INTEGER)`;
  try {
    await guardedBatch(db, [
      assertSql(sql`${activeUser(actor.id)}
        AND EXISTS (SELECT 1 FROM customer_invoices WHERE id = ${invoiceId} AND customer_id = ${actor.id} AND status = 'PAYMENT_REQUESTED' AND invoice_date <= ${paidOn}
          AND ${amt} + ${PAID_SUM(sql`customer_invoices.id`)} <= amount_paise)`),
      sql`INSERT INTO customer_payments (id, customer_invoice_id, customer_id, distributor_id, amount_paise, paid_on, mode, reference, created_by, created_at)
        SELECT ${id}, id, customer_id, distributor_id, ${amt}, ${paidOn}, ${mode}, ${reference}, ${actor.id}, ${now} FROM customer_invoices WHERE id = ${invoiceId} AND customer_id = ${actor.id}`,
      // Close open online attempts: the customer is settling manually. A capture that still arrives is flagged for refund by the webhook.
      sql`UPDATE payments SET status = 'FAILED', failure_reason = 'manual_payment_recorded', updated_at = ${now}
        WHERE customer_invoice_id = ${invoiceId} AND status IN ('CREATED','AUTHORIZED')`,
      sql`UPDATE customer_invoices SET status = 'PAID', paid_at = ${now}
        WHERE id = ${invoiceId} AND status = 'PAYMENT_REQUESTED' AND ${PAID_SUM(sql`customer_invoices.id`)} >= amount_paise`,
      sql`UPDATE orders SET status = 'PAID', updated_at = ${now}
        WHERE id = (SELECT order_id FROM customer_invoices WHERE id = ${invoiceId}) AND status = 'INVOICED'
          AND (SELECT status FROM customer_invoices WHERE id = ${invoiceId}) = 'PAID'`,
      assertSql(sql`EXISTS (SELECT 1 FROM customer_payments WHERE id = ${id})
        AND ${PAID_SUM(sql`${invoiceId}`)} <= (SELECT amount_paise FROM customer_invoices WHERE id = ${invoiceId})`),
    ]);
  } catch (e) {
    if (!isAssertFailure(e)) throw e;
    const again = await readOwn(db, actor.id, invoiceId);
    if (again.status === "ISSUED") throw notRequested();
    const l = Math.max(0, Number(again.amount) - Number(again.paid));
    if (amountPaise > l || again.status === "PAID") throw exceeds(again.status === "PAID" ? 0 : l);
    throw new AppError("CONFLICT", "Could not save the payment, please retry", 409);
  }
  const after = await readOwn(db, actor.id, invoiceId);
  return { id, outstandingPaise: Math.max(0, Number(after.amount) - Number(after.paid)) };
}

interface RawPayment { id: string; invoice_id: string; invoice_no: string; other_id: string; other_business: string | null; other_name: string; amount: number; paid_on: string; mode: string; reference: string | null; created_at: number }

/** Own payments (customer) or receipts from own customers (distributor), newest first. Other roles: 403. */
export async function listCustomerPayments(db: Db, actor: User, { page, limit }: { page: number; limit: number }): Promise<{ rows: CustomerPaymentView[]; total: number }> {
  assertRole(actor, "CUSTOMER", "DISTRIBUTOR");
  const isCustomer = actor.role === "CUSTOMER";
  const own = sql.raw(isCustomer ? "cp.customer_id" : "cp.distributor_id");
  const other = sql.raw(isCustomer ? "cp.distributor_id" : "cp.customer_id");
  const rows = await db.all<RawPayment>(sql`SELECT cp.id, cp.customer_invoice_id AS invoice_id, ci.invoice_no, u.id AS other_id, u.business_name AS other_business, u.name AS other_name,
      cp.amount_paise AS amount, cp.paid_on, cp.mode, cp.reference, cp.created_at
    FROM customer_payments cp JOIN customer_invoices ci ON ci.id = cp.customer_invoice_id JOIN users u ON u.id = ${other}
    WHERE ${own} = ${actor.id} ORDER BY cp.created_at DESC, cp.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`);
  const [t] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM customer_payments cp WHERE ${own} = ${actor.id}`);
  return {
    total: Number(t?.n ?? 0),
    rows: rows.map((r) => ({
      id: r.id, invoiceId: r.invoice_id, invoiceNo: r.invoice_no,
      counterparty: isCustomer ? partyLabel(r.other_business, "DISTRIBUTOR", r.other_id) : partyLabel(r.other_business, "CUSTOMER", r.other_id, r.other_name),
      amountPaise: Number(r.amount), paidOn: r.paid_on, mode: r.mode, reference: r.reference, createdAt: Number(r.created_at),
    })),
  };
}

interface RawBal { id: string; order_id: string; invoice_no: string; invoice_date: string; other_id: string; other_business: string | null; amount: number; paid: number; manual: number }

/** The customer's own invoices the distributor has requested payment for and that are not yet paid with paid and outstanding amounts (the "Invoices to pay" list). Newest 50. */
export async function listInvoicesToPay(db: Db, actor: User): Promise<CustomerInvoiceBalanceView[]> {
  assertRole(actor, "CUSTOMER");
  const rows = await db.all<RawBal>(sql`SELECT ci.id, ci.order_id, ci.invoice_no, ci.invoice_date, u.id AS other_id, u.business_name AS other_business, ci.amount_paise AS amount,
      ${PAID_SUM(sql`ci.id`)} AS paid, ${MANUAL_SUM(sql`ci.id`)} AS manual
    FROM customer_invoices ci JOIN users u ON u.id = ci.distributor_id
    WHERE ci.customer_id = ${actor.id} AND ci.status = 'PAYMENT_REQUESTED' ORDER BY ci.created_at DESC, ci.id DESC LIMIT 50`);
  return rows.map((r) => ({
    id: r.id, orderId: r.order_id, invoiceNo: r.invoice_no, invoiceDate: r.invoice_date, counterparty: partyLabel(r.other_business, "DISTRIBUTOR", r.other_id),
    amountPaise: Number(r.amount), paidPaise: Number(r.paid), manualPaidPaise: Number(r.manual), outstandingPaise: Number(r.amount) - Number(r.paid),
  }));
}
