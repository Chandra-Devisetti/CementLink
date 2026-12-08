import { describe, expect, it } from "vitest";
import { cancelTransportSchema, createTransportSchema, editTransportSchema } from "@/lib/validation/transport";
import { canAct, transporterPoState } from "@/server/domain/transport-status";
import { TRANSPORT_STATUSES } from "@/server/db/schema";

const T = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const base = { transporterId: T, vehicleNo: "ts 09-ab 1234", driverName: " Ravi Kumar ", driverPhone: "9876543210", pickupDate: "2099-01-01" };

describe("createTransportSchema", () => {
  it("normalises vehicle and trims names", () => {
    const v = createTransportSchema.parse(base);
    expect(v.vehicleNo).toBe("TS09AB1234");
    expect(v.driverName).toBe("Ravi Kumar");
    expect(v.note).toBeNull();
  });
  it("rejects bad fields and unknown keys", () => {
    for (const bad of [
      { ...base, vehicleNo: "AB" },
      { ...base, vehicleNo: "" },
      { ...base, driverPhone: "1234567890" },
      { ...base, driverName: "R" },
      { ...base, pickupDate: "2026-99-99" },
      { ...base, transporterId: "nope" },
      { ...base, note: "x".repeat(301) },
      { ...base, extra: 1 },
    ]) expect(createTransportSchema.safeParse(bad).success).toBe(false);
  });
  it("blank note becomes null", () => {
    expect(createTransportSchema.parse({ ...base, note: "  " }).note).toBeNull();
  });
});

describe("editTransportSchema", () => {
  it("needs version and at least one field; transporter cannot change", () => {
    expect(editTransportSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(editTransportSchema.safeParse({ driverName: "Ravi" }).success).toBe(false);
    expect(editTransportSchema.safeParse({ version: 0, transporterId: T }).success).toBe(false);
    const ok = editTransportSchema.parse({ version: 2, vehicleNo: "mh 12 ab 99" });
    expect(ok.vehicleNo).toBe("MH12AB99");
    expect("driverName" in ok).toBe(false);
  });
  it("note can be cleared with null or blank", () => {
    expect(editTransportSchema.parse({ version: 0, note: null }).note).toBeNull();
    expect(editTransportSchema.parse({ version: 0, note: "" }).note).toBeNull();
  });
});

describe("cancelTransportSchema", () => {
  it("requires an integer version, strict", () => {
    expect(cancelTransportSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(cancelTransportSchema.safeParse({}).success).toBe(false);
    expect(cancelTransportSchema.safeParse({ version: -1 }).success).toBe(false);
    expect(cancelTransportSchema.safeParse({ version: 1, x: 1 }).success).toBe(false);
  });
});

describe("canAct / transporterPoState", () => {
  it("only REQUESTED allows any action", () => {
    for (const s of TRANSPORT_STATUSES)
      for (const a of ["edit", "cancel", "accept", "reject"] as const) expect(canAct(s, a)).toBe(s === "REQUESTED");
  });
  it("dispatched states collapse", () => {
    expect(transporterPoState("ACCEPTED")).toBe("Awaiting dispatch");
    for (const s of ["DISPATCHED", "INVOICED", "PAID"]) expect(transporterPoState(s)).toBe("Dispatched");
  });
});
