import type { CustomerTransportView } from "@/server/domain/transport-status";

/** Read-only transport block under a PO on the customer's order (design T5). Details only for ACCEPTED/dispatched requests. */
export function CustomerTransportBlock({ transport }: { transport: CustomerTransportView }) {
  if (transport.state === "ARRANGING") return <p className="text-sm text-muted">Transport being arranged</p>;
  return (
    <section aria-label="Transport" className="mt-1 space-y-0.5 rounded-input border border-border p-2 text-sm">
      <p className="font-semibold">{transport.state === "DISPATCHED" ? "Dispatched" : "Transport arranged"}: {transport.transporterName}</p>
      <p>Vehicle {transport.vehicleNo}</p>
      <p>Driver {transport.driverName}, {/^\d{10}$/.test(transport.driverPhone) ? <a href={`tel:${transport.driverPhone}`} className="font-semibold text-primary underline">{transport.driverPhone}</a> : transport.driverPhone}</p>
      <p>Pickup {transport.pickupDate}</p>
    </section>
  );
}
