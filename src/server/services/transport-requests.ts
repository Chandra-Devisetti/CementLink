import { sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import { assertRole } from "../auth/assert-role";
import { activeUser } from "../db/fragments";
import { isUniqueViolation } from "../db/guard";
import type { User } from "../db/schema";
import { canAct, isDispatchedPo } from "../domain/transport-status";
import { todayIst } from "@/lib/dates";
import type { AcceptTransportInput, CancelTransportInput, CreateTransportInput, EditTransportInput, RejectTransportInput } from "@/lib/validation/transport";

/** Distributor side of transport requests (ADR V22.2). Every write is one conditional statement; 0 rows -> diagnose with a read. */

const MAX_PICKUP_DAYS = 90;

function assertPickup(date: string, now: number): void {
  const today = todayIst(new Date(now));
  if (date < today) throw new AppError("INVALID_DATE", "Pickup date cannot be in the past", 422, undefined, { pickupDate: "Pick today or a later date" });
  if (date > todayIst(new Date(now + MAX_PICKUP_DAYS * 86_400_000))) throw new AppError("INVALID_DATE", `Pickup date must be within ${MAX_PICKUP_DAYS} days`, 422, undefined, { pickupDate: `Pick a date within ${MAX_PICKUP_DAYS} days` });
}

/**
 * Create (INSERT...SELECT): the PO must be the actor's own and ACCEPTED with no dispatch, the transporter an ACTIVE TRANSPORTER.
 * A second open request hits the partial unique index -> 409 TRANSPORT_OPEN. The PO row is untouched (its version is not bumped).
 */
export async function createTransportRequest(db: Db, actor: User, poId: string, input: CreateTransportInput, now = Date.now()): Promise<{ id: string; version: number }> {
  assertRole(actor, "DISTRIBUTOR");
  assertPickup(input.pickupDate, now);
  const id = uuidv7();
  try {
    const res = await db.run(sql`INSERT INTO transport_requests
      (id, po_id, distributor_id, transporter_id, status, version, vehicle_no, driver_name, driver_phone, pickup_date, note, created_at, updated_at)
      SELECT ${id}, p.id, p.distributor_id, t.id, 'REQUESTED', 0, ${input.vehicleNo}, ${input.driverName}, ${input.driverPhone}, ${input.pickupDate}, ${input.note}, ${now}, ${now}
      FROM purchase_orders p JOIN users t ON t.id = ${input.transporterId} AND t.role = 'TRANSPORTER' AND t.status = 'ACTIVE'
      WHERE p.id = ${poId} AND p.distributor_id = ${actor.id} AND p.status = 'ACCEPTED' AND ${activeUser(actor.id)}
        AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.po_id = p.id)`);
    if (res.rowsAffected > 0) return { id, version: 0 };
  } catch (e) {
    if (isUniqueViolation(e, "transport_requests.po_id")) throw open();
    throw e;
  }
  return diagnoseCreate(db, actor, poId, input.transporterId);
}

const open = () => new AppError("TRANSPORT_OPEN", "This purchase order already has an open transport request", 409);

async function diagnoseCreate(db: Db, actor: User, poId: string, transporterId: string): Promise<never> {
  const [po] = await db.all<{ status: string }>(sql`SELECT status FROM purchase_orders WHERE id = ${poId} AND distributor_id = ${actor.id} AND status <> 'DRAFT'`);
  if (!po) throw new AppError("NOT_FOUND", "Purchase order not found", 404);
  if (isDispatchedPo(po.status)) throw new AppError("ALREADY_DISPATCHED", "This purchase order is already dispatched", 409);
  if (po.status !== "ACCEPTED") throw new AppError("INVALID_STATE", "Transport can be requested once the provider has accepted the purchase order", 409);
  const [openRow] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM transport_requests WHERE po_id = ${poId} AND status IN ('REQUESTED','ACCEPTED')`);
  if (Number(openRow?.n ?? 0) > 0) throw open();
  const [t] = await db.all<{ ok: number }>(sql`SELECT 1 AS ok FROM users WHERE id = ${transporterId} AND role = 'TRANSPORTER' AND status = 'ACTIVE'`);
  if (!t) throw new AppError("TRANSPORTER_UNAVAILABLE", "That transporter is not available", 422, undefined, { transporterId: "Pick an approved transporter" });
  throw new AppError("INVALID_STATE", "Transport could not be requested, please retry", 409);
}

interface OwnRequest {
  status: "REQUESTED" | "ACCEPTED" | "REJECTED" | "CANCELLED";
  version: number;
}

/** 0 rows updated: not the actor's request -> 404; not REQUESTED -> 409 INVALID_STATE; version moved -> 409 STALE. */
async function diagnoseChange(db: Db, actor: User, id: string, version: number, action: "edit" | "cancel"): Promise<never> {
  const [r] = await db.all<OwnRequest>(sql`SELECT status, version FROM transport_requests WHERE id = ${id} AND distributor_id = ${actor.id}`);
  if (!r) throw new AppError("NOT_FOUND", "Transport request not found", 404);
  if (!canAct(r.status, action)) throw new AppError("INVALID_STATE", `This transport request is ${r.status.toLowerCase()}; only a requested one can be ${action === "edit" ? "edited" : "cancelled"}`, 409);
  if (r.version !== version) throw new AppError("STALE", "This request changed, refresh and try again", 409);
  throw new AppError("INVALID_STATE", "Transport request could not be changed, please retry", 409);
}

const GUARD = (id: string, actor: User, version: number): SQL =>
  sql`id = ${id} AND distributor_id = ${actor.id} AND status = 'REQUESTED' AND version = ${version} AND ${activeUser(actor.id)}`;

/** Edit a REQUESTED request. Only the keys sent change. Bumps the request version (not the PO's). */
export async function editTransportRequest(db: Db, actor: User, id: string, input: EditTransportInput, now = Date.now()): Promise<{ version: number }> {
  assertRole(actor, "DISTRIBUTOR");
  if (input.pickupDate !== undefined) assertPickup(input.pickupDate, now);
  const sets: SQL[] = [];
  if (input.vehicleNo !== undefined) sets.push(sql`vehicle_no = ${input.vehicleNo}`);
  if (input.driverName !== undefined) sets.push(sql`driver_name = ${input.driverName}`);
  if (input.driverPhone !== undefined) sets.push(sql`driver_phone = ${input.driverPhone}`);
  if (input.pickupDate !== undefined) sets.push(sql`pickup_date = ${input.pickupDate}`);
  if (input.note !== undefined) sets.push(sql`note = ${input.note}`);
  const res = await db.run(sql`UPDATE transport_requests SET ${sql.join(sets, sql`, `)}, version = version + 1, updated_at = ${now} WHERE ${GUARD(id, actor, input.version)}`);
  if (res.rowsAffected > 0) return { version: input.version + 1 };
  return diagnoseChange(db, actor, id, input.version, "edit");
}

/** REQUESTED -> CANCELLED. Frees the PO for a new request. */
export async function cancelTransportRequest(db: Db, actor: User, id: string, input: CancelTransportInput, now = Date.now()): Promise<{ version: number }> {
  assertRole(actor, "DISTRIBUTOR");
  const res = await db.run(sql`UPDATE transport_requests SET status = 'CANCELLED', cancelled_at = ${now}, version = version + 1, updated_at = ${now} WHERE ${GUARD(id, actor, input.version)}`);
  if (res.rowsAffected > 0) return { version: input.version + 1 };
  return diagnoseChange(db, actor, id, input.version, "cancel");
}

/** 0 rows updated for the transporter: not theirs -> 404; not REQUESTED -> 409 INVALID_STATE; version moved -> 409 STALE; else PO/account no longer eligible -> 409 INVALID_STATE. */
async function diagnoseDecision(db: Db, actor: User, id: string, version: number, action: "accept" | "reject"): Promise<never> {
  const [r] = await db.all<OwnRequest>(sql`SELECT status, version FROM transport_requests WHERE id = ${id} AND transporter_id = ${actor.id}`);
  if (!r) throw new AppError("NOT_FOUND", "Transport request not found", 404);
  if (!canAct(r.status, action)) throw new AppError("INVALID_STATE", `This transport request is ${r.status.toLowerCase()}; only a requested one can be ${action === "accept" ? "accepted" : "rejected"}`, 409);
  if (r.version !== version) throw new AppError("STALE", "This request changed, refresh and try again", 409);
  throw new AppError("INVALID_STATE", "This request can no longer be decided, refresh and try again", 409);
}

const DECIDE = (id: string, actor: User, version: number): SQL =>
  sql`id = ${id} AND transporter_id = ${actor.id} AND status = 'REQUESTED' AND version = ${version} AND ${activeUser(actor.id)}
    AND EXISTS (SELECT 1 FROM users du WHERE du.id = transport_requests.distributor_id AND du.status = 'ACTIVE')
    AND EXISTS (SELECT 1 FROM purchase_orders p WHERE p.id = transport_requests.po_id AND p.status = 'ACCEPTED')`;

/** REQUESTED -> ACCEPTED by the assigned transporter, only if the PO is still ACCEPTED and the version is the one they saw. */
export async function acceptTransportRequest(db: Db, actor: User, id: string, input: AcceptTransportInput, now = Date.now()): Promise<{ version: number }> {
  assertRole(actor, "TRANSPORTER");
  const res = await db.run(sql`UPDATE transport_requests SET status = 'ACCEPTED', decided_at = ${now}, version = version + 1, updated_at = ${now} WHERE ${DECIDE(id, actor, input.version)}`);
  if (res.rowsAffected > 0) return { version: input.version + 1 };
  return diagnoseDecision(db, actor, id, input.version, "accept");
}

/** REQUESTED -> REJECTED with a reason. Frees the PO for a new request. */
export async function rejectTransportRequest(db: Db, actor: User, id: string, input: RejectTransportInput, now = Date.now()): Promise<{ version: number }> {
  assertRole(actor, "TRANSPORTER");
  const res = await db.run(sql`UPDATE transport_requests SET status = 'REJECTED', reject_reason = ${input.reason}, decided_at = ${now}, version = version + 1, updated_at = ${now} WHERE ${DECIDE(id, actor, input.version)}`);
  if (res.rowsAffected > 0) return { version: input.version + 1 };
  return diagnoseDecision(db, actor, id, input.version, "reject");
}
