import { describe, expect, it } from "vitest";
import { transporterBucket, transporterPoState } from "@/server/domain/transport-status";
import { acceptTransportSchema, rejectTransportSchema } from "@/lib/validation/transport";

describe("transporterBucket", () => {
  it("maps status x PO state to chips", () => {
    expect(transporterBucket("REQUESTED", "Awaiting dispatch")).toBe("requested");
    expect(transporterBucket("REQUESTED", "Dispatched")).toBe("past");
    expect(transporterBucket("ACCEPTED", "Awaiting dispatch")).toBe("accepted");
    expect(transporterBucket("ACCEPTED", "Dispatched")).toBe("past");
    expect(transporterBucket("REJECTED", "Awaiting dispatch")).toBe("past");
    expect(transporterBucket("CANCELLED", "Awaiting dispatch")).toBe("past");
  });
  it("transporterPoState hides invoiced/paid behind Dispatched", () => {
    const table: [string, string][] = [["PLACED", "Awaiting dispatch"], ["ACCEPTED", "Awaiting dispatch"], ["DISPATCHED", "Dispatched"], ["INVOICED", "Dispatched"], ["PAID", "Dispatched"]];
    for (const [s, v] of table) expect(transporterPoState(s)).toBe(v);
  });
});

describe("accept/reject schemas", () => {
  it("accept needs only a version", () => {
    expect(acceptTransportSchema.safeParse({ version: 0 }).success).toBe(true);
    expect(acceptTransportSchema.safeParse({}).success).toBe(false);
    expect(acceptTransportSchema.safeParse({ version: 0, x: 1 }).success).toBe(false);
  });
  it("reject needs a trimmed non-empty reason <= 300", () => {
    expect(rejectTransportSchema.parse({ version: 1, reason: "  busy " }).reason).toBe("busy");
    for (const reason of ["", "  ", "x".repeat(301), "a\u0000b"]) expect(rejectTransportSchema.safeParse({ version: 1, reason }).success).toBe(false);
  });
});
