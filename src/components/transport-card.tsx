"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/client-api";
import { istDate } from "@/lib/dates";
import { isDispatchedPo } from "@/server/domain/transport-status";
import type { PoStatus } from "@/server/db/schema";
import type { DistributorTransportView } from "@/server/services/transport-views";
import { TransportRequestForm } from "./transport-request-form";
import { TransportStatusBadge } from "./transport-status-badge";
import { Button } from "./ui";

const OUTLINE = "border border-border bg-transparent text-text";
const fmt = (ms: number) => new Date(`${istDate(ms)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

function Summary({ r }: { r: DistributorTransportView }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt className="text-muted">Transporter</dt><dd>{r.transporterName}{r.transporterCity ? `, ${r.transporterCity}` : ""}</dd>
      <dt className="text-muted">Vehicle</dt><dd>{r.vehicleNo}</dd>
      <dt className="text-muted">Driver</dt><dd>{r.driverName}, {r.driverPhone}</dd>
      <dt className="text-muted">Pickup</dt><dd>{r.pickupDate}</dd>
      {r.note && (<><dt className="text-muted">Note</dt><dd>{r.note}</dd></>)}
    </dl>
  );
}

interface Props {
  poId: string;
  poStatus: PoStatus;
  request: DistributorTransportView | null;
  today: string;
  /** Earliest needed-by date among the PO's orders. */
  neededBy: string | null;
}

/** Distributor's Transport card on the PO page (design T2). Hidden unless the PO is ACCEPTED or later with a request. */
export function TransportCard({ poId, poStatus, request, today, neededBy }: Props) {
  const router = useRouter();
  const [form, setForm] = useState<"create" | "edit" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dispatched = isDispatchedPo(poStatus);
  if (poStatus !== "ACCEPTED" && !dispatched) return null;

  const done = () => { setForm(null); setNotice(null); router.refresh(); };
  const conflict = (m: string) => { setForm(null); setConfirming(false); setNotice(m); router.refresh(); };
  async function cancel() {
    if (!request) return;
    setBusy(true);
    const r = await sendJson(`/api/transport-requests/${request.id}/cancel`, "POST", { version: request.version });
    setBusy(false);
    setConfirming(false);
    if (r.ok) return done();
    setNotice(r.error);
    if (r.status === 409) router.refresh();
  }

  const open = request && (request.status === "REQUESTED" || request.status === "ACCEPTED");
  const canRequest = !dispatched && !open;
  const formEl = form && (
    <TransportRequestForm poId={poId} today={today} neededBy={neededBy} request={request} mode={form} onDone={done} onConflict={conflict} onCancel={() => setForm(null)} />
  );

  return (
    <section aria-label="Transport" className="space-y-3 rounded-card border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xl font-semibold">Transport</h2>
        {request && <TransportStatusBadge status={request.status} />}
      </div>
      {notice && <p role="alert" className="rounded-input border border-danger p-3 text-sm text-danger">{notice}</p>}
      {dispatched ? (
        request?.status === "ACCEPTED" ? <Summary r={request} /> : <p className="text-sm text-muted">Dispatched</p>
      ) : request?.status === "REQUESTED" ? (
        <>
          <Summary r={request} />
          {form === "edit" ? formEl : confirming ? (
            <div className="space-y-2">
              <p className="text-sm">Cancel? The transporter will no longer see it.</p>
              <div className="flex gap-2">
                <Button type="button" disabled={busy} className="bg-danger text-primary-fg" onClick={() => void cancel()}>Confirm cancel</Button>
                <Button type="button" disabled={busy} className={OUTLINE} onClick={() => setConfirming(false)}>Keep request</Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button type="button" className={OUTLINE} onClick={() => { setNotice(null); setForm("edit"); }}>Edit details</Button>
              <Button type="button" className={OUTLINE} onClick={() => setConfirming(true)}>Cancel request</Button>
            </div>
          )}
        </>
      ) : request?.status === "ACCEPTED" ? (
        <>
          <Summary r={request} />
          <p className="text-sm text-muted">Provider can now dispatch. Locked once accepted.</p>
        </>
      ) : (
        <>
          {request?.status === "REJECTED" && <p role="status" className="rounded-input border border-danger p-3 text-sm text-danger">{request.transporterName} rejected: {request.rejectReason}</p>}
          {request?.status === "CANCELLED" && request.cancelledAt !== null && <p className="text-sm text-muted">Cancelled on {fmt(request.cancelledAt)}</p>}
          {!request && <p className="rounded-input border border-info p-3 text-sm">Provider accepted. Arrange transport so they can dispatch.</p>}
          {canRequest && form === "create" ? formEl : canRequest && (
            <Button type="button" onClick={() => { setNotice(null); setForm("create"); }}>{request?.status === "REJECTED" ? "Request another transporter" : "Request transport"}</Button>
          )}
        </>
      )}
    </section>
  );
}
