import Link from "next/link";
import { formatTonnes } from "@/lib/qty";
import { deliveriesHref, poLinkFromDeliveries } from "@/lib/deliveries-nav";
import type { DeliveryFlagFilter, DeliveryRow } from "@/server/services/deliveries";
import { PoStatusBadge } from "./po-status-badge";
import { TransportStatusBadge } from "./transport-status-badge";
import { cn } from "./ui";

export const CHIPS: { key: DeliveryFlagFilter | "all"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "needs_transport", label: "Needs transport" },
  { key: "at_risk", label: "At risk" },
  { key: "in_transit", label: "In transit" },
];

const EMPTY: Record<string, string> = {
  all: "No deliveries yet. Placed purchase orders show up here.",
  needs_transport: "Nothing needs transport right now.",
  at_risk: "Nothing is at risk.",
  in_transit: "Nothing is in transit.",
};

/** Distributor Deliveries board (design T5): chips are links, rows link to the PO page where transport is requested. */
export function DeliveriesView({ rows, total, active, page, limit }: { rows: DeliveryRow[]; total: number; active: DeliveryFlagFilter | "all"; page: number; limit: number }) {
  return (
    <div className="space-y-3">
      <nav aria-label="Delivery filters" className="flex flex-wrap gap-2">
        {CHIPS.map((c) => (
          <Link
            key={c.key}
            href={deliveriesHref(c.key)}
            aria-current={c.key === active ? "page" : undefined}
            className={cn("min-h-11 rounded-input border border-border px-3 py-2 text-sm font-semibold", c.key === active && "bg-primary text-primary-fg")}
          >
            {c.label}
          </Link>
        ))}
      </nav>
      {rows.length === 0 && total > 0 ? (
        <p className="rounded-card border border-border bg-surface p-4">
          No more results. <Link href={deliveriesHref(active)} className="font-semibold text-primary">Back to page 1</Link>
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-card border border-border bg-surface p-4">{EMPTY[active]}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.poId} className="space-y-1 rounded-card border border-border bg-surface p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="font-semibold">
                  <span className="tabular-nums">{formatTonnes(r.qtyKg)}</span>
                  <span className="font-normal text-muted"> - {r.providerName}</span>
                </p>
                <PoStatusBadge status={r.poStatus} />
              </div>
              <p className="text-sm text-muted">
                {r.city ? `Delivery ${r.city}` : "Delivery"}
                {r.neededBy ? `, needed by ${r.neededBy}` : ""}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {r.request && <TransportStatusBadge status={r.request.status} />}
                {r.request && <span>{r.request.transporterName}, {r.request.vehicleNo}</span>}
                {r.needsTransport && <span className="rounded-input border border-warning px-2 py-0.5 text-xs font-semibold text-warning">Needs transport</span>}
                {r.atRisk && <span className="rounded-input border border-danger px-2 py-0.5 text-xs font-semibold text-danger">At risk</span>}
              </div>
              <Link href={poLinkFromDeliveries(r.poId, active)} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary">
                {r.needsTransport ? "Request transport" : "Open PO"}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {total > limit && (page > 1 || rows.length > 0) && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm">
          {page > 1 ? <Link href={deliveriesHref(active, page - 1)} className="min-h-11 py-2 font-semibold text-primary">Previous</Link> : <span />}
          <span className="text-muted">Page {page} of {Math.ceil(total / limit)} ({total} deliveries)</span>
          {page * limit < total ? <Link href={deliveriesHref(active, page + 1)} className="min-h-11 py-2 font-semibold text-primary">Next</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
