"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { sendJson } from "@/lib/client-api";
import { formatTonnes } from "@/lib/qty";
import { transporterBucket, type TransporterBucket } from "@/server/domain/transport-status";
import type { TransporterTransportView } from "@/server/services/transport-views";
import { TransportStatusBadge } from "./transport-status-badge";
import { AlertBox, Button, cn } from "./ui";

const OUTLINE = "border border-border bg-transparent text-text";
const CHIPS: { key: TransporterBucket; label: string }[] = [
  { key: "requested", label: "Requested" },
  { key: "accepted", label: "Accepted" },
  { key: "past", label: "Past" },
];
const EMPTY: Record<TransporterBucket, string> = {
  requested: "No requests yet. Distributors will send them here.",
  accepted: "Nothing accepted and waiting for dispatch.",
  past: "No past requests.",
};

function Card({ r, onNotice }: { r: TransporterTransportView; onNotice: (m: string | null) => void }) {
  const router = useRouter();
  const [mode, setMode] = useState<"accept" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The same card stays mounted across refreshes; a new version means the server data moved, so drop any half-done action.
  useEffect(() => { setMode(null); setReason(""); setErr(null); }, [r.version]);

  async function send(action: "accept" | "reject") {
    if (action === "reject" && reason.trim() === "") return setErr("Give a reason so the distributor can re-plan");
    setBusy(true);
    onNotice(null);
    const res = await sendJson(`/api/transport-requests/${r.id}/${action}`, "POST", action === "accept" ? { version: r.version } : { version: r.version, reason: reason.trim() });
    setBusy(false);
    if (res.ok) { setMode(null); setErr(null); router.refresh(); return; }
    if (res.status === 409) { setMode(null); setErr(null); onNotice(res.error); router.refresh(); return; }
    setErr(res.error);
  }

  const first = r.items[0];
  const decidable = r.status === "REQUESTED" && r.poState === "Awaiting dispatch";
  const stateLabel = r.status === "ACCEPTED" && r.poState === "Dispatched" ? "Dispatched" : null;
  return (
    <li className="space-y-2 rounded-card border border-border bg-surface p-4" aria-label={`Request PO #${r.poRef}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="font-semibold">PO #{r.poRef} <span className="font-normal text-muted">{formatTonnes(r.qtyKg)}</span></p>
        <div className="flex items-center gap-2">
          {stateLabel && <span className="rounded-input border border-border px-2 py-0.5 text-xs font-semibold">{stateLabel}</span>}
          <TransportStatusBadge status={r.status} />
        </div>
      </div>
      <p className="text-sm">{r.providerName}{r.providerCity ? `, ${r.providerCity}` : ""}{first ? ` to ${first.city}${first.pincode ? ` ${first.pincode}` : ""}` : ""}</p>
      {r.items.map((i, k) => (
        <p key={k} className="text-sm text-muted">Deliver: {i.address ? `${i.address}, ` : ""}{i.city}{i.pincode ? ` ${i.pincode}` : ""} ({formatTonnes(i.qtyKg)}) | Needed {i.neededBy}</p>
      ))}
      <p className="text-sm">Distributor: {r.distributorName}</p>
      <p className="text-sm">Vehicle {r.vehicleNo} | {r.driverName}{r.driverPhone ? ` ${r.driverPhone}` : ""}</p>
      <p className="text-sm">Pickup {r.pickupDate}{r.note ? ` | Note: ${r.note}` : ""}</p>
      {r.status === "REJECTED" && r.rejectReason && <p className="text-sm text-danger">Rejected: {r.rejectReason}</p>}
      {err && <AlertBox>{err}</AlertBox>}
      {decidable && mode === null && (
        <div className="flex justify-between gap-2">
          <Button type="button" className={cn(OUTLINE, "text-danger")} onClick={() => { setErr(null); setMode("reject"); }}>Reject</Button>
          <Button type="button" onClick={() => { setErr(null); setMode("accept"); }}>Accept</Button>
        </div>
      )}
      {decidable && mode === "accept" && (
        <div role="alertdialog" aria-label={`Accept PO #${r.poRef}`} className="space-y-2 rounded-input border border-border p-3">
          <p className="text-sm">Accept PO #{r.poRef}? Provider will dispatch using these details.</p>
          <div className="flex gap-2">
            <Button type="button" disabled={busy} onClick={() => void send("accept")}>Confirm accept</Button>
            <Button type="button" disabled={busy} className={OUTLINE} onClick={() => setMode(null)}>Back</Button>
          </div>
        </div>
      )}
      {decidable && mode === "reject" && (
        <div role="dialog" aria-label={`Reject PO #${r.poRef}`} className="space-y-2 rounded-input border border-border p-3">
          <label htmlFor={`reason-${r.id}`} className="text-sm font-semibold">Reason</label>
          <textarea id={`reason-${r.id}`} value={reason} maxLength={300} rows={3} onChange={(e) => setReason(e.target.value)} className="w-full rounded-input border border-border bg-surface p-3 text-base" />
          <div className="flex gap-2">
            <Button type="button" disabled={busy} className="bg-danger text-primary-fg" onClick={() => void send("reject")}>Reject request</Button>
            <Button type="button" disabled={busy} className={OUTLINE} onClick={() => setMode(null)}>Back</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Transporter dashboard list (design T3): chips Requested / Accepted / Past, filtered client-side over the newest rows. */
export function TransporterRequestsView({ rows, total, requested }: { rows: TransporterTransportView[]; total: number; requested: number }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [chip, setChip] = useState<TransporterBucket>("requested");
  const bucketOf = (r: TransporterTransportView) => transporterBucket(r.status, r.poState);
  const fresh = Math.max(requested, rows.filter((r) => bucketOf(r) === "requested").length);
  const shown = rows.filter((r) => bucketOf(r) === chip);
  return (
    <section aria-label="Transport requests" className="space-y-3">
      <div className="flex items-center gap-2">
        <div role="group" aria-label="Filter" className="flex flex-wrap gap-2">
          {CHIPS.map((c) => (
            <button key={c.key} type="button" aria-pressed={chip === c.key} onClick={() => setChip(c.key)}
              className={cn("min-h-11 rounded-input border px-3 text-sm font-semibold", chip === c.key ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface")}>
              {c.label}
            </button>
          ))}
        </div>
        {fresh > 0 && <span className="rounded-input border border-info px-2 py-0.5 text-xs font-semibold text-info">New ({fresh})</span>}
      </div>
      {notice && <p role="status" className="rounded-input border border-info p-3 text-sm">{notice}</p>}
      {shown.length === 0 ? (
        <p className="rounded-card border border-border bg-surface p-4">{rows.length === 0 ? "No transport requests yet. Distributors will send them here." : EMPTY[chip]}</p>
      ) : (
        <ul className="space-y-2">{shown.map((r) => <Card key={r.id} r={r} onNotice={setNotice} />)}</ul>
      )}
      {rows.length < total && <p className="text-sm text-muted">Showing the latest {rows.length} of {total} requests.</p>}
    </section>
  );
}
