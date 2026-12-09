import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { Db } from "@/server/db/client";

/**
 * Test fixture: inserts a transport request for a PO straight into the DB (bypasses the service rules).
 * accept defaults to true (ACCEPTED, as the dispatch gate needs); accept:false leaves it REQUESTED. Defaults to the first ACTIVE transporter.
 */
export async function arrangeTransport(
  db: Db,
  opts: { poId: string; transporterId?: string; accept?: boolean; pickupDate?: string; now?: number },
): Promise<{ id: string; transporterId: string }> {
  const now = opts.now ?? Date.now();
  const [po] = await db.all<{ distributor_id: string }>(sql`SELECT distributor_id FROM purchase_orders WHERE id = ${opts.poId}`);
  if (!po) throw new Error("arrangeTransport: PO not found");
  const transporterId =
    opts.transporterId ??
    (await db.all<{ id: string }>(sql`SELECT id FROM users WHERE role = 'TRANSPORTER' AND status = 'ACTIVE' ORDER BY id LIMIT 1`))[0]?.id;
  if (!transporterId) throw new Error("arrangeTransport: no ACTIVE transporter");
  const id = uuidv7();
  const accept = opts.accept !== false;
  const status = accept ? "ACCEPTED" : "REQUESTED";
  await db.run(sql`INSERT INTO transport_requests (id, po_id, distributor_id, transporter_id, status, version, vehicle_no, driver_name, driver_phone, pickup_date, decided_at, created_at, updated_at)
    VALUES (${id}, ${opts.poId}, ${po.distributor_id}, ${transporterId}, ${status}, 0, 'TS09AB1234', 'Ravi Kumar', '9876543210', ${opts.pickupDate ?? "2099-01-01"}, ${accept ? now : null}, ${now}, ${now})`);
  return { id, transporterId };
}

/** Inserts an ACTIVE transporter when none exists (older suites never register one). */
async function ensureTransporter(db: Db): Promise<void> {
  const [t] = await db.all<{ id: string }>(sql`SELECT id FROM users WHERE role = 'TRANSPORTER' AND status = 'ACTIVE' LIMIT 1`);
  if (t) return;
  const id = uuidv7();
  await db.run(sql`INSERT INTO users (id, email, password_hash, role, status, name, business_name, phone, city, created_at)
    VALUES (${id}, ${`fixture-${id}@x.com`}, 'x', 'TRANSPORTER', 'ACTIVE', 'Fixture Transporter', 'Fixture Transports', '9000000000', 'Pune', ${Date.now()})`);
}

/**
 * Body for POST /api/pos/:id/dispatch under the V22e gate: arranges an ACCEPTED transport request for the PO
 * (creating a transporter when needed; reuses the PO's ACCEPTED request) and returns { dispatchDate, transportRequestId }.
 */
export async function dispatchBody(db: Db, poId: string, dispatchDate: string): Promise<{ dispatchDate: string; transportRequestId: string }> {
  const [open] = await db.all<{ id: string }>(sql`SELECT id FROM transport_requests WHERE po_id = ${poId} AND status = 'ACCEPTED' LIMIT 1`);
  if (open) return { dispatchDate, transportRequestId: open.id };
  await ensureTransporter(db);
  const t = await arrangeTransport(db, { poId });
  return { dispatchDate, transportRequestId: t.id };
}
