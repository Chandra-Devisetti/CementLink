import type { TransportStatus } from "../db/schema";

export type TransportAction = "edit" | "cancel" | "accept" | "reject";

/** Every action is allowed from REQUESTED only; ACCEPTED, REJECTED and CANCELLED are final (ADR V22.2). */
export function canAct(status: TransportStatus, action: TransportAction): boolean {
  void action; // one rule today; the parameter keeps call sites explicit for later per-action rules
  switch (status) {
    case "REQUESTED":
      return true;
    case "ACCEPTED":
    case "REJECTED":
    case "CANCELLED":
      return false;
    default: {
      const _never: never = status;
      return _never;
    }
  }
}

/** PO statuses meaning the goods have left (dispatched, invoiced or paid). */
export function isDispatchedPo(poStatus: string): boolean {
  return poStatus === "DISPATCHED" || poStatus === "INVOICED" || poStatus === "PAID";
}

export type TransporterPoState = "Awaiting dispatch" | "Dispatched";

/** What a transporter may learn about the PO: dispatched (incl. invoiced and paid) or not. */
export function transporterPoState(poStatus: string): TransporterPoState {
  return isDispatchedPo(poStatus) ? "Dispatched" : "Awaiting dispatch";
}

export type TransporterBucket = "requested" | "accepted" | "past";

/** Dashboard chip for a request: open ones to decide, accepted awaiting dispatch, everything else (incl. dispatched) is past. */
export function transporterBucket(status: TransportStatus, poState: TransporterPoState): TransporterBucket {
  switch (status) {
    case "REQUESTED":
      return poState === "Dispatched" ? "past" : "requested";
    case "ACCEPTED":
      return poState === "Dispatched" ? "past" : "accepted";
    case "REJECTED":
    case "CANCELLED":
      return "past";
    default: {
      const _never: never = status;
      return _never;
    }
  }
}

/** What a customer may see of the PO's transport (V22f). Only ACCEPTED/dispatched requests carry details. */
export type CustomerTransportView =
  | { state: "ARRANGING" }
  | { state: "ARRANGED" | "DISPATCHED"; transporterName: string; vehicleNo: string; driverName: string; driverPhone: string; pickupDate: string };

export interface CustomerTransportRow {
  /** Only ever an ACCEPTED request (callers filter REJECTED/CANCELLED/REQUESTED in SQL). */
  transporterName: string;
  vehicleNo: string;
  driverName: string;
  driverPhone: string;
  pickupDate: string;
}

/** Builds the customer block. No accepted request -> "ARRANGING" (never discloses rejected/cancelled/requested details). */
export function customerTransportView(row: CustomerTransportRow | null, poStatus: string): CustomerTransportView {
  if (!row) return { state: "ARRANGING" };
  return {
    state: isDispatchedPo(poStatus) ? "DISPATCHED" : "ARRANGED",
    transporterName: row.transporterName, vehicleNo: row.vehicleNo, driverName: row.driverName, driverPhone: row.driverPhone, pickupDate: row.pickupDate,
  };
}

export interface DeliveryFlags {
  needsTransport: boolean;
  atRisk: boolean;
  inTransit: boolean;
}

/**
 * Distributor Deliveries flags. Needs transport = PO ACCEPTED and no open (REQUESTED/ACCEPTED) request.
 * At risk = needed-by before today (IST) and the goods have not left (PLACED or ACCEPTED). In transit = PO DISPATCHED.
 */
export function deliveryFlags(i: { poStatus: string; requestStatus: TransportStatus | null; neededBy: string | null; today: string }): DeliveryFlags {
  const open = i.requestStatus === "REQUESTED" || i.requestStatus === "ACCEPTED";
  const undispatched = i.poStatus === "PLACED" || i.poStatus === "ACCEPTED";
  return {
    needsTransport: i.poStatus === "ACCEPTED" && !open,
    atRisk: undispatched && i.neededBy !== null && i.neededBy < i.today,
    inTransit: i.poStatus === "DISPATCHED",
  };
}
