import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import { assertRole } from "../auth/assert-role";
import type { TransportStatus, User } from "../db/schema";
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
