import { and, eq, sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import { assertRole } from "../auth/assert-role";
import { activeLink } from "../db/fragments";
import { assertSql, guardedBatch, isAssertFailure } from "../db/guard";
import { orderAllocations, orders, type OrderStatus, type PoStatus, type User } from "../db/schema";
import type { CreateOrderInput } from "@/lib/validation/orders";
import { getOrderChain, type OrderChain } from "./customer-invoices";
import { istDate } from "@/lib/dates";
import { partyLabel } from "./party-label";
import { customerTransportView, type CustomerTransportView } from "../domain/transport-status";

export interface OrderSummary {
  id: string;
  status: OrderStatus;
  qtyKg: number;
  /** Quantity not allocated to a provider: the distributor's choice. */
  choiceKg: number;
  city: string;
  neededBy: string;
  createdAt: number;
  distributorId: string;
  distributorName: string;
  customerName: string;
}

export interface OrderDetail extends OrderSummary {
  /** Customer invoice, latest payment and (distributor only) provider invoices. */
  chain: OrderChain;
  /** IST date the distributor marked the order delivered (lower bound for the customer invoice date). */
  deliveredOn: string | null;
  address: string;
  pincode: string;
  rejectReason: string | null;
  allocations: Array<{ providerId: string; providerName: string; qtyKg: number }>;
  customer: { id: string; name: string };
  /** The order's items per PO. Customers never see DRAFT POs and never see rates; provider is null on a draft without one. */
  pos: Array<{ poId: string; status: PoStatus; providerName: string | null; qtyKg: number; dispatchDate: string | null; vehicleNo: string | null;
    /** Customer only: ACCEPTED/dispatched request details, else "ARRANGING". Item-scoped: only POs holding this order's items. */
    transport?: CustomerTransportView }>;
}

const CHOICE = sql`(o.qty_kg - COALESCE((SELECT SUM(a.qty_kg) FROM order_allocations a WHERE a.order_id = o.id), 0))`;

/**
 * Create an order (G: guarded batch). Pre-assert: customer and distributor are ACTIVE with an ACTIVE
 * distributor-customer link, and every allocated provider has an ACTIVE link to that distributor (a count match
 * is implied by one activeLink per allocation). Post-assert: SUM(allocations) <= qty and the row count matches.
 */
export async function createOrder(db: Db, actor: User, input: CreateOrderInput, now = Date.now()): Promise<{ id: string; choiceKg: number }> {
  assertRole(actor, "CUSTOMER");
  const id = uuidv7();
  const allocSum = input.allocations.reduce((s, a) => s + a.qtyKg, 0);
  const providerGate = input.allocations.map((a) => sql`${activeLink(a.providerId, input.distributorId, "PROVIDER_DISTRIBUTOR")}`);
  const gate = sql.join([sql`${activeLink(input.distributorId, actor.id, "DISTRIBUTOR_CUSTOMER")}`, ...providerGate], sql` AND `);
  try {
    await guardedBatch(db, [
      assertSql(gate),
      db.insert(orders).values({
        id, customerId: actor.id, distributorId: input.distributorId, qtyKg: input.qtyKg,
        address: input.address, city: input.city, pincode: input.pincode, neededBy: input.neededBy,
        status: "REQUESTED", createdAt: now, updatedAt: now,
      }),
      ...input.allocations.map((a) =>
        db.insert(orderAllocations).values({ id: uuidv7(), orderId: id, providerId: a.providerId, qtyKg: a.qtyKg, createdAt: now }),
      ),
      // Post-conditions read back from the database, never from JS constants.
      assertSql(sql`(SELECT COALESCE(SUM(qty_kg), 0) FROM order_allocations WHERE order_id = ${id}) <= (SELECT qty_kg FROM orders WHERE id = ${id})
        AND (SELECT count(*) FROM order_allocations WHERE order_id = ${id}) = ${input.allocations.length}`),
    ]);
  } catch (e) {
    if (isAssertFailure(e)) await diagnoseCreate(db, actor, input);
    throw e;
  }
  return { id, choiceKg: input.qtyKg - allocSum };
}

async function diagnoseCreate(db: Db, actor: User, input: CreateOrderInput): Promise<never> {
  const [d] = await db.all<{ ok: number }>(sql`SELECT (${activeLink(input.distributorId, actor.id, "DISTRIBUTOR_CUSTOMER")}) AS ok`);
  if (!d?.ok) throw new AppError("NOT_LINKED", "You are not linked to this distributor", 403);
  for (const a of input.allocations) {
    const [p] = await db.all<{ ok: number }>(sql`SELECT (${activeLink(a.providerId, input.distributorId, "PROVIDER_DISTRIBUTOR")}) AS ok`);
    if (!p?.ok) throw new AppError("PROVIDER_NOT_LINKED", "A chosen provider is not linked to this distributor", 422);
  }
  throw new AppError("CONFLICT", "Could not place the order, please retry", 409);
}

/** Customer cancels its own order while REQUESTED (C). */
export async function cancelOrder(db: Db, actor: User, orderId: string, now = Date.now()): Promise<void> {
  assertRole(actor, "CUSTOMER");
  const res = await db.run(sql`
    UPDATE orders SET status = 'CANCELLED', cancelled_at = ${now}, updated_at = ${now}
    WHERE id = ${orderId} AND customer_id = ${actor.id} AND status = 'REQUESTED'`);
  if (res.rowsAffected > 0) return;
  const [row] = await db.select({ status: orders.status }).from(orders).where(and(eq(orders.id, orderId), eq(orders.customerId, actor.id)));
  if (!row) throw new AppError("NOT_FOUND", "Order not found", 404);
  throw new AppError("INVALID_STATE", `Order is ${row.status.toLowerCase().replace("_", " ")}, only a requested order can be cancelled`, 409);
}

/** Distributor marks its DISPATCHED order delivered (C): a single conditional UPDATE, so a double click has one winner. */
export async function deliverOrder(db: Db, actor: User, orderId: string, now = Date.now()): Promise<void> {
  assertRole(actor, "DISTRIBUTOR");
  const res = await db.run(sql`
    UPDATE orders SET status = 'DELIVERED', delivered_at = ${now}, updated_at = ${now}
    WHERE id = ${orderId} AND distributor_id = ${actor.id} AND status = 'DISPATCHED'`);
  if (res.rowsAffected > 0) return;
  const [row] = await db.select({ status: orders.status }).from(orders).where(and(eq(orders.id, orderId), eq(orders.distributorId, actor.id)));
  if (!row) throw new AppError("NOT_FOUND", "Order not found", 404);
  throw new AppError("INVALID_STATE", `Order is ${row.status.toLowerCase().replace(/_/g, " ")}, only a dispatched order can be marked delivered`, 409);
}

interface RawOrder {
  id: string;
  status: OrderStatus;
  qty_kg: number;
  choice_kg: number;
  city: string;
  address: string;
  pincode: string;
  needed_by: string;
  reject_reason: string | null;
  created_at: number;
  delivered_at: number | null;
  distributor_id: string;
  d_business: string | null;
  customer_id: string;
  c_name: string;
  c_business: string | null;
}

const SELECT = sql`SELECT o.id, o.status, o.qty_kg, ${CHOICE} AS choice_kg, o.city, o.address, o.pincode, o.needed_by, o.reject_reason, o.created_at, o.delivered_at,
    o.distributor_id, d.business_name AS d_business, o.customer_id, c.name AS c_name, c.business_name AS c_business
  FROM orders o JOIN users d ON d.id = o.distributor_id JOIN users c ON c.id = o.customer_id`;

/** The distributor of an order is the counterparty of the customer's link row, so it may see the customer's own name. */
function toSummary(r: RawOrder, actor: User): OrderSummary {
  return {
    id: r.id, status: r.status, qtyKg: r.qty_kg, choiceKg: r.choice_kg, city: r.city, neededBy: r.needed_by, createdAt: r.created_at,
    distributorId: r.distributor_id,
    distributorName: partyLabel(r.d_business, "DISTRIBUTOR", r.distributor_id),
    customerName: partyLabel(r.c_business, "CUSTOMER", r.customer_id, actor.role === "DISTRIBUTOR" ? r.c_name : null),
  };
}

function scope(actor: User): SQL {
  switch (actor.role) {
    case "CUSTOMER":
      return sql`o.customer_id = ${actor.id}`;
    case "DISTRIBUTOR":
      return sql`o.distributor_id = ${actor.id}`;
    case "PROVIDER":
    case "ADMIN":
    case "TRANSPORTER":
      throw new AppError("FORBIDDEN", "Not allowed", 403);
    default: {
      const _never: never = actor.role;
      void _never;
      throw new AppError("FORBIDDEN", "Not allowed", 403);
    }
  }
}

/** Own orders (customer) or orders addressed to the caller (distributor), newest first. */
export async function listOrders(
  db: Db,
  actor: User,
  opts: { status?: OrderStatus; page: number; limit: number },
): Promise<{ rows: OrderSummary[]; total: number }> {
  assertRole(actor, "CUSTOMER", "DISTRIBUTOR");
  const status = opts.status ? sql`AND o.status = ${opts.status}` : sql``;
  const rows = await db.all<RawOrder>(
    sql`${SELECT} WHERE ${scope(actor)} ${status} ORDER BY o.created_at DESC, o.id DESC LIMIT ${opts.limit} OFFSET ${(opts.page - 1) * opts.limit}`,
  );
  const [t] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM orders o WHERE ${scope(actor)} ${status}`);
  return { rows: rows.map((r) => toSummary(r, actor)), total: Number(t?.n ?? 0) };
}

/** One order with its allocations. Out-of-scope ids are 404. */
export async function getOrder(db: Db, actor: User, orderId: string): Promise<OrderDetail> {
  assertRole(actor, "CUSTOMER", "DISTRIBUTOR");
  const [r] = await db.all<RawOrder>(sql`${SELECT} WHERE o.id = ${orderId} AND ${scope(actor)}`);
  if (!r) throw new AppError("NOT_FOUND", "Order not found", 404);
  const allocs = await db.all<{ provider_id: string; business_name: string | null; qty_kg: number }>(
    sql`SELECT a.provider_id, p.business_name, a.qty_kg FROM order_allocations a JOIN users p ON p.id = a.provider_id
        WHERE a.order_id = ${orderId} ORDER BY a.created_at, a.id`,
  );
  const hide = actor.role === "CUSTOMER" ? sql`AND p.status NOT IN ('DRAFT','REJECTED')` : sql`AND p.status <> 'REJECTED'`;
  const pos = await db.all<{ po_id: string; status: PoStatus; provider_id: string | null; business_name: string | null; qty_kg: number; dp_date: string | null; dp_vehicle: string | null }>(
    sql`SELECT p.id AS po_id, p.status, p.provider_id, u.business_name, i.qty_kg, dp.dispatch_date AS dp_date, dp.vehicle_no AS dp_vehicle FROM po_items i
        JOIN purchase_orders p ON p.id = i.po_id LEFT JOIN users u ON u.id = p.provider_id LEFT JOIN dispatches dp ON dp.po_id = p.id
        WHERE i.order_id = ${orderId} ${hide} ORDER BY p.created_at, p.id`,
  );
  const accepted = actor.role === "CUSTOMER" ? await acceptedTransport(db, pos.map((x) => x.po_id)) : null;
  const summary = toSummary(r, actor);
  const chain = await getOrderChain(db, actor, orderId);
  return {
    ...summary,
    chain,
    deliveredOn: r.delivered_at === null ? null : istDate(Number(r.delivered_at)),
    address: r.address, pincode: r.pincode, rejectReason: r.reject_reason,
    allocations: allocs.map((a) => ({ providerId: a.provider_id, providerName: partyLabel(a.business_name, "PROVIDER", a.provider_id), qtyKg: a.qty_kg })),
    customer: { id: r.customer_id, name: summary.customerName },
    pos: pos.map((x) => ({
      poId: x.po_id, status: x.status, qtyKg: x.qty_kg, dispatchDate: x.dp_date, vehicleNo: x.dp_vehicle,
      ...(accepted ? { transport: customerTransportView(accepted.get(x.po_id) ?? null, x.status) } : {}),
      providerName: x.provider_id ? partyLabel(x.business_name, "PROVIDER", x.provider_id) : null,
    })),
  };
}

/** Customer transport details by PO id: ACCEPTED requests only (REQUESTED/REJECTED/CANCELLED are filtered here, in SQL). Explicit columns. */
async function acceptedTransport(db: Db, poIds: string[]) {
  const out = new Map<string, { transporterName: string; vehicleNo: string; driverName: string; driverPhone: string; pickupDate: string }>();
  if (poIds.length === 0) return out;
  const rows = await db.all<{ po_id: string; transporter_id: string; t_business: string | null; vehicle_no: string; driver_name: string; driver_phone: string; pickup_date: string }>(
    sql`SELECT r.po_id, r.transporter_id, t.business_name AS t_business, r.vehicle_no, r.driver_name, r.driver_phone, r.pickup_date
        FROM transport_requests r JOIN users t ON t.id = r.transporter_id
        WHERE r.status = 'ACCEPTED' AND r.po_id IN (${sql.join(poIds.map((i) => sql`${i}`), sql`, `)})`,
  );
  for (const r of rows) {
    out.set(r.po_id, { transporterName: partyLabel(r.t_business, "TRANSPORTER", r.transporter_id), vehicleNo: r.vehicle_no, driverName: r.driver_name, driverPhone: r.driver_phone, pickupDate: r.pickup_date });
  }
  return out;
}
