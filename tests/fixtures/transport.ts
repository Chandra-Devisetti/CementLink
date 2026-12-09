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
