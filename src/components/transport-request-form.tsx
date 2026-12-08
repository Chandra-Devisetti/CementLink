"use client";

import { useCallback, useEffect, useState } from "react";
import { sendJson } from "@/lib/client-api";
import type { DistributorTransportView } from "@/server/services/transport-views";
import { AlertBox, Button, Field } from "./ui";

interface Transporter {
  id: string;
  businessName: string;
  city: string | null;
}

interface Props {
  poId: string;
  today: string;
  neededBy: string | null;
  /** Edit mode when the request is REQUESTED; otherwise prefill (re-request after reject) or blank. */
  request: DistributorTransportView | null;
  mode: "create" | "edit";
  onDone: () => void;
  /** 409: the request or PO changed underneath us; the card shows the message and refreshes. */
  onConflict: (message: string) => void;
  onCancel: () => void;
}

type Fields = { vehicleNo: string; driverName: string; driverPhone: string; pickupDate: string; note: string };

/** Only the fields that differ from the stored request (a past stored pickup date must not be re-sent). */
function changedFields(request: DistributorTransportView, next: Fields): Partial<Fields> {
  const out: Partial<Fields> = {};
  for (const k of Object.keys(next) as (keyof Fields)[]) {
    if (next[k] !== (request[k] ?? "")) out[k] = next[k];
  }
  return out;
}

/** Create / edit form for a transport request. Inline (no modal) so it works the same on a 360px screen. */
export function TransportRequestForm({ poId, today, neededBy, request, mode, onDone, onConflict, onCancel }: Props) {
  const [transporters, setTransporters] = useState<Transporter[] | null>(null);
  const [transporterId, setTransporterId] = useState(mode === "edit" ? (request?.transporterId ?? "") : "");
  const [vehicleNo, setVehicle] = useState(request?.vehicleNo ?? "");
  const [driverName, setName] = useState(request?.driverName ?? "");
  const [driverPhone, setPhone] = useState(request?.driverPhone ?? "");
  const [pickupDate, setPickup] = useState(request?.status === "REQUESTED" ? request.pickupDate : today);
  const [note, setNote] = useState(request?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [loadError, setLoadError] = useState(false);
  const load = useCallback(() => {
    let live = true;
    setLoadError(false);
    setTransporters(null);
    void fetch("/api/directory/transporters?limit=50")
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { data?: Transporter[] };
        if (live) setTransporters(j.data ?? []);
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => (mode === "create" ? load() : undefined), [load, mode]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const common = { vehicleNo, driverName, driverPhone, pickupDate, note };
    const changes = mode === "edit" && request ? changedFields(request, common) : {};
    if (mode === "edit" && Object.keys(changes).length === 0) {
      setBusy(false);
      return onCancel();
    }
    const r =
      mode === "edit" && request
        ? await sendJson(`/api/transport-requests/${request.id}`, "PATCH", { version: request.version, ...changes })
        : await sendJson(`/api/pos/${poId}/transport-requests`, "POST", { transporterId, ...common });
    setBusy(false);
    if (r.ok) return onDone();
    if (r.status === 409) return onConflict(r.error);
    setError(r.error);
  }

  const empty = !loadError && transporters !== null && transporters.length === 0 && mode === "create";
  const late = neededBy !== null && pickupDate > neededBy;
  return (
    <form aria-label={mode === "edit" ? "Edit transport request" : "Request transport"} className="space-y-3" onSubmit={(e) => void submit(e)}>
      {mode === "create" && (
        <div className="space-y-1">
          <label htmlFor="tr-transporter" className="text-sm font-semibold">Transporter</label>
          <select id="tr-transporter" className="min-h-11 w-full rounded-input border border-border bg-surface px-3 text-base" value={transporterId} required onChange={(e) => setTransporterId(e.target.value)}>
            <option value="">{transporters === null ? "Loading..." : "Pick a transporter"}</option>
            {(transporters ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.businessName}{t.city ? `, ${t.city}` : ""}</option>
            ))}
          </select>
          {loadError && (
            <div className="space-y-2">
              <AlertBox>Could not load transporters. Check your connection and try again.</AlertBox>
              <Button type="button" className="border border-border bg-transparent text-text" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          {empty && <p className="text-sm text-muted">No approved transporters yet</p>}
        </div>
      )}
      {mode === "edit" && request && <p className="text-sm text-muted">Transporter: {request.transporterName}</p>}
      <Field id="tr-vehicle" label="Vehicle no" value={vehicleNo} maxLength={16} autoCapitalize="characters" required onChange={(e) => setVehicle(e.target.value)} />
      <Field id="tr-driver" label="Driver name" value={driverName} maxLength={80} required onChange={(e) => setName(e.target.value)} />
      <Field id="tr-phone" label="Driver phone" inputMode="numeric" value={driverPhone} maxLength={10} required onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} />
      <Field id="tr-pickup" type="date" label="Pickup date" value={pickupDate} min={today} required onChange={(e) => setPickup(e.target.value)} />
      {late && <p className="text-sm text-warning">After needed-by {neededBy}</p>}
      <Field id="tr-note" label="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
      {error && <p role="alert" className="rounded-input border border-danger p-3 text-sm text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || empty || (mode === "create" && transporterId === "")}>{mode === "edit" ? "Save changes" : "Send request"}</Button>
        <Button type="button" disabled={busy} className="border border-border bg-transparent text-text" onClick={onCancel}>Close</Button>
      </div>
    </form>
  );
}
