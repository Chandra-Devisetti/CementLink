import { describe, expect, it } from "vitest";
import { dispatchSchema, rejectPoSchema } from "@/lib/validation/po-lifecycle";

const TR = "0192f3a4-5b6c-7d8e-9f01-23456789abcd";
describe("dispatchSchema", () => {
  it("accepts exactly a date and a transport request id", () => {
    expect(dispatchSchema.parse({ dispatchDate: "2026-11-14", transportRequestId: TR })).toEqual({ dispatchDate: "2026-11-14", transportRequestId: TR });
  });
  it.each([
    [{ dispatchDate: "2026-02-30", transportRequestId: TR }],
    [{ dispatchDate: "14-11-2026", transportRequestId: TR }],
    [{ dispatchDate: "", transportRequestId: TR }],
    [{ dispatchDate: "2026-11-14" }],
    [{ transportRequestId: TR }],
    [{ dispatchDate: "2026-11-14", transportRequestId: "nope" }],
    [{ dispatchDate: "2026-11-14", transportRequestId: TR, vehicleNo: "TS09AB1234" }],
    [{ dispatchDate: "2026-11-14", transportRequestId: TR, driverPhone: "9876543210" }],
    [{ dispatchDate: "2026-11-14", transportRequestId: TR, extra: 1 }],
  ])("rejects %j", (body) => {
    expect(dispatchSchema.safeParse(body).success).toBe(false);
  });
});

describe("rejectPoSchema", () => {
  it("requires a trimmed reason of at most 300 chars and no unknown keys", () => {
    expect(rejectPoSchema.parse({ reason: "  Out of stock " })).toEqual({ reason: "Out of stock" });
    expect(rejectPoSchema.safeParse({ reason: "  " }).success).toBe(false);
    expect(rejectPoSchema.safeParse({ reason: "x".repeat(301) }).success).toBe(false);
    expect(rejectPoSchema.safeParse({ reason: "ok", x: 1 }).success).toBe(false);
  });
});
