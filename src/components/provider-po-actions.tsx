"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/client-api";
import type { ProviderTransportView } from "@/server/services/transport-views";
import { TransportStatusBadge } from "./transport-status-badge";
import { Button, Field } from "./ui";

const OUTLINE = "border border-border bg-transparent text-text";

/** Runs one provider action, refreshes the page on success and shows the server's message otherwise. */
function useAction(poId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(path: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const r = await sendJson(`/api/pos/${poId}/${path}`, "POST", body);
    setBusy(false);
    if (r.ok) router.refresh();
    else setError(r.error);
    return r.ok;
  }
  return { busy, error, run };
}

const ErrorLine = ({ error }: { error: string | null }) => (error ? <p role="alert" className="text-sm text-danger">{error}</p> : null);

/** PLACED: accept or reject (reason required, confirm step). */
export function AcceptRejectPanel({ poId }: { poId: string }) {
  const { busy, error, run } = useAction(poId);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  if (rejecting) {
    return (
      <form
        aria-label="Reject purchase order"
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run("reject", { reason });
        }}
      >
        <Field id="po-reject-reason" label="Reason for rejecting" value={reason} maxLength={300} required onChange={(e) => setReason(e.target.value)} />
        <div className="flex gap-2">
          <Button type="submit" disabled={busy || reason.trim() === ""} className="bg-danger text-primary-fg">Confirm reject</Button>
          <Button type="button" disabled={busy} className={OUTLINE} onClick={() => setRejecting(false)}>Keep purchase order</Button>
        </div>
        <ErrorLine error={error} />
      </form>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button type="button" disabled={busy} onClick={() => void run("accept")}>Accept</Button>
        <Button type="button" disabled={busy} className={OUTLINE} onClick={() => setRejecting(true)}>Reject</Button>
      </div>
      <ErrorLine error={error} />
    </div>
  );
}

const WAITING: Record<string, string> = {
  NONE: "Waiting for the distributor to arrange transport.",
  REQUESTED: "Waiting for the transporter to accept the transport request.",
  REJECTED: "The transporter rejected the request. Waiting for the distributor to arrange new transport.",
  CANCELLED: "The distributor cancelled the request. Waiting for new transport.",
};

/** ACCEPTED: the Transport card, and the dispatch form once the transporter has accepted. The date is limited to the order date through today (IST); the server re-checks. */
export function DispatchForm({ poId, today, placedOn, transport }: { poId: string; today: string; placedOn: string; transport: ProviderTransportView | null }) {
  const { busy, error, run } = useAction(poId);
  const d = transport?.details ?? null;
  const defaultDate = d && d.pickupDate < today ? d.pickupDate : today;
  const [dispatchDate, setDate] = useState(defaultDate < placedOn ? placedOn : defaultDate);
  const ready = transport !== null && d !== null;
  return (
    <section aria-label="Transport" className="space-y-3 rounded-card border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xl font-semibold">Transport</h2>
        {transport && <TransportStatusBadge status={transport.status} />}
      </div>
      {transport && (
        <p className="text-sm">{transport.transporterName}{transport.transporterCity ? `, ${transport.transporterCity}` : ""}</p>
      )}
      {!ready && <p role="status" className="rounded-input border border-border p-3 text-sm">{WAITING[transport?.status ?? "NONE"]}</p>}
      {d && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted">Vehicle</dt><dd>{d.vehicleNo}</dd>
          <dt className="text-muted">Driver</dt><dd>{d.driverName}, {d.driverPhone}</dd>
          <dt className="text-muted">Pickup</dt><dd>{d.pickupDate}</dd>
        </dl>
      )}
      <form
        aria-label="Dispatch purchase order"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (transport) void run("dispatch", { dispatchDate, transportRequestId: transport.id });
        }}
      >
        <Field id="dispatch-date" type="date" label="Dispatch date" value={dispatchDate} min={placedOn} max={today} required disabled={!ready} onChange={(e) => setDate(e.target.value)} />
        <Button type="submit" disabled={busy || !ready || dispatchDate === ""}>Mark dispatched</Button>
        <ErrorLine error={error} />
      </form>
    </section>
  );
}
