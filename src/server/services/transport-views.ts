import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import { assertRole } from "../auth/assert-role";
import type { TransportStatus, User } from "../db/schema";
import { transporterPoState, type TransporterPoState } from "../domain/transport-status";
import { liveItem } from "../db/fragments";
import { partyLabel } from "./party-label";

/** Read projections of transport requests. Explicit column lists only. V22c: the distributor's own requests. */

export interface DistributorTransportView {
  id: string;
  poId: string;
  status: TransportStatus;
  version: number;
  transporterId: string;
  transporterName: string;
  transporterCity: string | null;
  vehicleNo: string;
  driverName: string;
  driverPhone: string;
  pickupDate: string;
  note: string | null;
  rejectReason: string | null;
  createdAt: number;
  decidedAt: number | null;
  cancelledAt: number | null;
}

interface Raw {
  id: string; po_id: string; status: TransportStatus; version: number; transporter_id: string; t_business: string | null; t_city: string | null;
  vehicle_no: string; driver_name: string; driver_phone: string; pickup_date: string; note: string | null; reject_reason: string | null;
  created_at: number; decided_at: number | null; cancelled_at: number | null;
}

const SELECT = sql`SELECT r.id, r.po_id, r.status, r.version, r.transporter_id, t.business_name AS t_business, t.city AS t_city,
  r.vehicle_no, r.driver_name, r.driver_phone, r.pickup_date, r.note, r.reject_reason, r.created_at, r.decided_at, r.cancelled_at
  FROM transport_requests r JOIN users t ON t.id = r.transporter_id`;

const toView = (r: Raw): DistributorTransportView => ({
  id: r.id, poId: r.po_id, status: r.status, version: Number(r.version), transporterId: r.transporter_id,
  transporterName: partyLabel(r.t_business, "TRANSPORTER", r.transporter_id), transporterCity: r.t_city,
  vehicleNo: r.vehicle_no, driverName: r.driver_name, driverPhone: r.driver_phone, pickupDate: r.pickup_date, note: r.note,
  rejectReason: r.reject_reason, createdAt: Number(r.created_at),
  decidedAt: r.decided_at === null ? null : Number(r.decided_at), cancelledAt: r.cancelled_at === null ? null : Number(r.cancelled_at),
});

export async function listForDistributor(
  db: Db,
  actor: User,
  opts: { status?: TransportStatus; page: number; limit: number },
): Promise<{ rows: DistributorTransportView[]; total: number }> {
  assertRole(actor, "DISTRIBUTOR");
  const where = opts.status ? sql`r.distributor_id = ${actor.id} AND r.status = ${opts.status}` : sql`r.distributor_id = ${actor.id}`;
  const rows = await db.all<Raw>(sql`${SELECT} WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ${opts.limit} OFFSET ${(opts.page - 1) * opts.limit}`);
  const [c] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM transport_requests r WHERE ${where}`);
  return { rows: rows.map(toView), total: Number(c?.n ?? 0) };
}

export async function getForDistributor(db: Db, actor: User, id: string): Promise<DistributorTransportView> {
  assertRole(actor, "DISTRIBUTOR");
  const [r] = await db.all<Raw>(sql`${SELECT} WHERE r.id = ${id} AND r.distributor_id = ${actor.id}`);
  if (!r) throw new AppError("NOT_FOUND", "Transport request not found", 404);
  return toView(r);
}

/** The newest request on the distributor's own PO (an open one is always the newest), or null. */
export async function transportForPos(db: Db, actor: User, poId: string): Promise<DistributorTransportView | null> {
  assertRole(actor, "DISTRIBUTOR");
  const [r] = await db.all<Raw>(sql`${SELECT} WHERE r.po_id = ${poId} AND r.distributor_id = ${actor.id} ORDER BY r.created_at DESC, r.id DESC LIMIT 1`);
  return r ? toView(r) : null;
}

/** V22d: the transporter's own requests. Explicit columns only: no rates, totals, invoices, payments, emails, user phones or customer names. */
export interface TransporterTransportView {
  id: string;
  poRef: string;
  status: TransportStatus;
  version: number;
  poState: TransporterPoState;
  qtyKg: number;
  providerName: string;
  providerCity: string | null;
  distributorName: string;
  /** Address and pincode are null once the request is REJECTED or CANCELLED (the job is no longer theirs). */
  items: { qtyKg: number; address: string | null; city: string; pincode: string | null; neededBy: string }[];
  vehicleNo: string;
  driverName: string;
  driverPhone: string | null;
  pickupDate: string;
  note: string | null;
  rejectReason: string | null;
  createdAt: number;
  decidedAt: number | null;
}

interface TRaw {
  id: string; po_id: string; status: TransportStatus; version: number; po_status: string; qty_kg: number; pr_business: string | null; pr_id: string | null; pr_city: string | null;
  d_business: string | null; d_id: string; vehicle_no: string; driver_name: string; driver_phone: string; pickup_date: string; note: string | null;
  reject_reason: string | null; created_at: number; decided_at: number | null;
}
interface TItem { po_id: string; qty_kg: number; address: string; city: string; pincode: string; needed_by: string }

const T_SELECT = sql`SELECT r.id, r.po_id, r.status, r.version, p.status AS po_status, p.qty_kg, pr.business_name AS pr_business, pr.id AS pr_id, pr.city AS pr_city,
  d.business_name AS d_business, d.id AS d_id, r.vehicle_no, r.driver_name, r.driver_phone, r.pickup_date, r.note, r.reject_reason, r.created_at, r.decided_at
  FROM transport_requests r JOIN purchase_orders p ON p.id = r.po_id JOIN users d ON d.id = r.distributor_id LEFT JOIN users pr ON pr.id = p.provider_id`;

async function toTransporterViews(db: Db, rows: TRaw[]): Promise<TransporterTransportView[]> {
  const poIds = [...new Set(rows.map((r) => r.po_id))];
  const items = poIds.length === 0 ? [] : await db.all<TItem>(sql`SELECT i.po_id, i.qty_kg, o.address, o.city, o.pincode, o.needed_by
    FROM po_items i JOIN orders o ON o.id = i.order_id WHERE i.po_id IN (${sql.join(poIds.map((i) => sql`${i}`), sql`, `)}) AND ${liveItem("i")} ORDER BY i.created_at, i.id`);
  return rows.map((r) => {
    const closed = r.status === "REJECTED" || r.status === "CANCELLED";
    return {
    id: r.id, poRef: r.po_id.slice(-4), status: r.status, version: Number(r.version), poState: transporterPoState(r.po_status), qtyKg: Number(r.qty_kg),
    providerName: partyLabel(r.pr_business, "PROVIDER", r.pr_id ?? r.po_id), providerCity: r.pr_city, distributorName: partyLabel(r.d_business, "DISTRIBUTOR", r.d_id),
    items: items.filter((i) => i.po_id === r.po_id).map((i) => ({ qtyKg: Number(i.qty_kg), address: closed ? null : i.address, city: i.city, pincode: closed ? null : i.pincode, neededBy: i.needed_by })),
    vehicleNo: r.vehicle_no, driverName: r.driver_name, driverPhone: closed ? null : r.driver_phone, pickupDate: r.pickup_date, note: r.note, rejectReason: r.reject_reason,
    createdAt: Number(r.created_at), decidedAt: r.decided_at === null ? null : Number(r.decided_at),
    };
  });
}

export async function listForTransporter(
  db: Db,
  actor: User,
  opts: { status?: TransportStatus; page: number; limit: number },
): Promise<{ rows: TransporterTransportView[]; total: number; requested: number }> {
  assertRole(actor, "TRANSPORTER");
  const where = opts.status ? sql`r.transporter_id = ${actor.id} AND r.status = ${opts.status}` : sql`r.transporter_id = ${actor.id}`;
  const rows = await db.all<TRaw>(sql`${T_SELECT} WHERE ${where} ORDER BY (r.status = 'REQUESTED') DESC, r.created_at DESC, r.id DESC LIMIT ${opts.limit} OFFSET ${(opts.page - 1) * opts.limit}`);
  const [c] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM transport_requests r WHERE ${where}`);
  const [q] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM transport_requests r WHERE r.transporter_id = ${actor.id} AND r.status = 'REQUESTED'`);
  return { rows: await toTransporterViews(db, rows), total: Number(c?.n ?? 0), requested: Number(q?.n ?? 0) };
}

/** Foreign or unknown id -> 404 (no existence leak). */
export async function getForTransporter(db: Db, actor: User, id: string): Promise<TransporterTransportView> {
  assertRole(actor, "TRANSPORTER");
  const rows = await db.all<TRaw>(sql`${T_SELECT} WHERE r.id = ${id} AND r.transporter_id = ${actor.id}`);
  const [view] = await toTransporterViews(db, rows);
  if (!view) throw new AppError("NOT_FOUND", "Transport request not found", 404);
  return view;
}

/** V22e: what the PO's provider may see of the newest transport request. Status always; contact details only once ACCEPTED. */
export interface ProviderTransportView {
  id: string;
  status: TransportStatus;
  transporterName: string;
  transporterCity: string | null;
  details: { vehicleNo: string; driverName: string; driverPhone: string; pickupDate: string } | null;
}

export async function transportForProvider(db: Db, actor: User, poId: string): Promise<ProviderTransportView | null> {
  assertRole(actor, "PROVIDER");
  const [r] = await db.all<Raw>(sql`${SELECT} JOIN purchase_orders p ON p.id = r.po_id
    WHERE r.po_id = ${poId} AND p.provider_id = ${actor.id} AND p.status <> 'DRAFT' ORDER BY r.created_at DESC, r.id DESC LIMIT 1`);
  if (!r) return null;
  const accepted = r.status === "ACCEPTED";
  return {
    id: r.id, status: r.status, transporterName: partyLabel(r.t_business, "TRANSPORTER", r.transporter_id), transporterCity: r.t_city,
    details: accepted ? { vehicleNo: r.vehicle_no, driverName: r.driver_name, driverPhone: r.driver_phone, pickupDate: r.pickup_date } : null,
  };
}

const list = (ids: readonly string[]) => sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`;

/** The provider's PO ids (from `poIds`) that have an ACCEPTED transport request, for the list badge. Foreign ids never match. */
export async function transportReadyPoIds(db: Db, actor: User, poIds: readonly string[]): Promise<Set<string>> {
  assertRole(actor, "PROVIDER");
  if (poIds.length === 0) return new Set();
  const rows = await db.all<{ po_id: string }>(sql`SELECT DISTINCT r.po_id FROM transport_requests r JOIN purchase_orders p ON p.id = r.po_id
    WHERE p.provider_id = ${actor.id} AND r.status = 'ACCEPTED' AND r.po_id IN ${list(poIds)}`);
  return new Set(rows.map((r) => r.po_id));
}
