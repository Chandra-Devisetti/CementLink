import { describe, expect, it } from "vitest";
import { customerTransportView, deliveryFlags } from "@/server/domain/transport-status";

const row = { transporterName: "Meena", vehicleNo: "TS09AB1234", driverName: "Ravi", driverPhone: "9876543210", pickupDate: "2030-01-01" };
const T = "2030-06-10";

describe("customerTransportView", () => {
  it("no accepted request -> arranging, no details", () => {
    expect(customerTransportView(null, "ACCEPTED")).toEqual({ state: "ARRANGING" });
  });
  it("accepted -> arranged with details; dispatched/invoiced/paid -> dispatched", () => {
    expect(customerTransportView(row, "ACCEPTED")).toEqual({ state: "ARRANGED", ...row });
    for (const s of ["DISPATCHED", "INVOICED", "PAID"]) expect(customerTransportView(row, s).state).toBe("DISPATCHED");
  });
});

describe("deliveryFlags", () => {
  it("needs transport: ACCEPTED PO without open request", () => {
    expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: null, neededBy: "2031-01-01", today: T }).needsTransport).toBe(true);
    for (const r of ["REJECTED", "CANCELLED"] as const) expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: r, neededBy: null, today: T }).needsTransport).toBe(true);
    for (const r of ["REQUESTED", "ACCEPTED"] as const) expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: r, neededBy: null, today: T }).needsTransport).toBe(false);
    expect(deliveryFlags({ poStatus: "PLACED", requestStatus: null, neededBy: null, today: T }).needsTransport).toBe(false);
    expect(deliveryFlags({ poStatus: "DISPATCHED", requestStatus: null, neededBy: null, today: T }).needsTransport).toBe(false);
  });
  it("at risk: needed-by strictly before today and not dispatched", () => {
    expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: null, neededBy: "2030-06-09", today: T }).atRisk).toBe(true);
    expect(deliveryFlags({ poStatus: "PLACED", requestStatus: null, neededBy: "2030-06-09", today: T }).atRisk).toBe(true);
    expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: null, neededBy: T, today: T }).atRisk).toBe(false);
    for (const s of ["DISPATCHED", "INVOICED", "PAID"]) expect(deliveryFlags({ poStatus: s, requestStatus: "ACCEPTED", neededBy: "2020-01-01", today: T }).atRisk).toBe(false);
    expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: null, neededBy: null, today: T }).atRisk).toBe(false);
  });
  it("in transit: DISPATCHED only", () => {
    expect(deliveryFlags({ poStatus: "DISPATCHED", requestStatus: "ACCEPTED", neededBy: null, today: T }).inTransit).toBe(true);
    expect(deliveryFlags({ poStatus: "ACCEPTED", requestStatus: "ACCEPTED", neededBy: null, today: T }).inTransit).toBe(false);
  });
});
