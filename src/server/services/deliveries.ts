import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { assertRole } from "../auth/assert-role";
import type { PoStatus, TransportStatus, User } from "../db/schema";
import { deliveryFlags, type DeliveryFlags } from "../domain/transport-status";
import { liveItem } from "../db/fragments";
import { partyLabel } from "./party-label";

/** V22f: the distributor's Deliveries board. Own POs only (scoped in every query), explicit columns, no money. */

export const DELIVERY_FLAGS = ["needs_transport", "at_risk", "in_transit"] as const;
export type DeliveryFlagFilter = (typeof DELIVERY_FLAGS)[number];

export interface DeliveryRow extends DeliveryFlags {
  poId: string;
  poStatus: PoStatus;
  qtyKg: number;
  providerName: string;
  city: string | null;
  neededBy: string | null;
  request: { id: string; status: TransportStatus; transporterName: string; vehicleNo: string; driverName: string; pickupDate: string } | null;
}

interface PRaw { id: string; status: PoStatus; qty_kg: number; pr_business: string | null; provider_id: string | null; needed_by: string | null; city: string | null }
interface RRaw { id: string; po_id: string; status: TransportStatus; t_business: string | null; transporter_id: string; vehicle_no: string; driver_name: string; pickup_date: string }

const list = (ids: readonly string[]) => sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`;

/** Flag predicates over the `d` subquery (needed_by, status, open_n). Must match domain deliveryFlags. */
function flagWhere(f: DeliveryFlagFilter | undefined, today: string) {
  switch (f) {
    case undefined: return sql`1 = 1`;
    case "needs_transport": return sql`d.status = 'ACCEPTED' AND d.open_n = 0`;
    case "at_risk": return sql`d.status IN ('PLACED','ACCEPTED') AND d.needed_by IS NOT NULL AND d.needed_by < ${today}`;
    case "in_transit": return sql`d.status = 'DISPATCHED'`;
  }
}

export async function listDeliveries(
  db: Db,
  actor: User,
  opts: { flag?: DeliveryFlagFilter; page: number; limit: number; today: string },
): Promise<{ rows: DeliveryRow[]; total: number }> {
  assertRole(actor, "DISTRIBUTOR");
  const cityCol = sql`, (SELECT o.city FROM po_items i JOIN orders o ON o.id = i.order_id WHERE i.po_id = p.id AND ${liveItem("i")} ORDER BY i.created_at, i.id LIMIT 1) AS city`;
  // One builder for both queries so the predicates cannot drift; the city subquery is only evaluated for the listed page.
  const from = (withCity: boolean) => sql`FROM (SELECT p.id, p.status, p.qty_kg, p.provider_id, p.created_at,
      (SELECT MIN(o.needed_by) FROM po_items i JOIN orders o ON o.id = i.order_id WHERE i.po_id = p.id AND ${liveItem("i")}) AS needed_by,
      (SELECT count(*) FROM transport_requests r WHERE r.po_id = p.id AND r.status IN ('REQUESTED','ACCEPTED')) AS open_n${withCity ? cityCol : sql``}
    FROM purchase_orders p WHERE p.distributor_id = ${actor.id} AND p.status NOT IN ('DRAFT','REJECTED')) d
    LEFT JOIN users pr ON pr.id = d.provider_id
    WHERE ${flagWhere(opts.flag, opts.today)}`;
  const pos = await db.all<PRaw>(sql`SELECT d.id, d.status, d.qty_kg, pr.business_name AS pr_business, d.provider_id, d.needed_by, d.city ${from(true)}
    ORDER BY d.created_at DESC, d.id DESC LIMIT ${opts.limit} OFFSET ${(opts.page - 1) * opts.limit}`);
  const [c] = await db.all<{ n: number }>(sql`SELECT count(*) AS n ${from(false)}`);
  const ids = pos.map((p) => p.id);
  const reqs = ids.length === 0 ? [] : await db.all<RRaw>(sql`SELECT r.id, r.po_id, r.status, t.business_name AS t_business, r.transporter_id, r.vehicle_no, r.driver_name, r.pickup_date
    FROM transport_requests r JOIN users t ON t.id = r.transporter_id
    WHERE r.distributor_id = ${actor.id} AND r.po_id IN ${list(ids)} ORDER BY r.created_at DESC, r.id DESC`);
  const newest = new Map<string, RRaw>();
  for (const r of reqs) if (!newest.has(r.po_id)) newest.set(r.po_id, r);

  const rows = pos.map((p): DeliveryRow => {
    const r = newest.get(p.id) ?? null;
    return {
      poId: p.id, poStatus: p.status, qtyKg: Number(p.qty_kg), providerName: partyLabel(p.pr_business, "PROVIDER", p.provider_id ?? p.id),
      city: p.city, neededBy: p.needed_by,
      request: r && { id: r.id, status: r.status, transporterName: partyLabel(r.t_business, "TRANSPORTER", r.transporter_id), vehicleNo: r.vehicle_no, driverName: r.driver_name, pickupDate: r.pickup_date },
      ...deliveryFlags({ poStatus: p.status, requestStatus: r?.status ?? null, neededBy: p.needed_by, today: opts.today }),
    };
  });
  return { rows, total: Number(c?.n ?? 0) };
}
