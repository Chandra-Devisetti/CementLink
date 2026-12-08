import { describe, expect, it } from "vitest";
import { registerSchema } from "@/lib/validation/auth";
import { DASHBOARD_PATH } from "@/lib/roles";
import { BUILT_HREFS, ROLE_NAV } from "@/lib/nav";
import { decideApi, decidePage } from "@/server/auth/decide";

const base = { name: "Meena", email: "m@x.com", password: "password123", role: "TRANSPORTER", phone: "9876543210", businessName: "Meena Transports", city: "Pune" };

describe("V22b registration schema", () => {
  it("accepts a transporter with business name, city and phone", () => {
    expect(registerSchema.safeParse(base).success).toBe(true);
  });
  it.each(["businessName", "city"])("rejects a transporter without %s", (k) => {
    const r = registerSchema.safeParse({ ...base, [k]: undefined });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path[0] === k)).toBe(true);
  });
  it("rejects a bad phone and still refuses ADMIN", () => {
    expect(registerSchema.safeParse({ ...base, phone: "12" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, role: "ADMIN" }).success).toBe(false);
  });
});

describe("V22b routing and nav", () => {
  it("lands on /transporter/requests", () => {
    expect(DASHBOARD_PATH.TRANSPORTER).toBe("/transporter/requests");
  });
  it("has a transporter shell with a built Requests tab", () => {
    expect(ROLE_NAV.TRANSPORTER.map((i) => i.href)).toEqual(["/transporter/requests"]);
    expect(BUILT_HREFS.has("/transporter/requests")).toBe(true);
  });
  it("other roles are sent to their own dashboard from /transporter pages; transporter is gated elsewhere", () => {
    for (const role of ["CUSTOMER", "DISTRIBUTOR", "PROVIDER", "ADMIN"] as const) {
      expect(decidePage({ id: "1", role, status: "ACTIVE" }, ["TRANSPORTER"])).toEqual({ ok: false, redirectTo: DASHBOARD_PATH[role] });
      expect(decideApi({ id: "1", role, status: "ACTIVE" }, ["TRANSPORTER"])).toMatchObject({ ok: false, code: "FORBIDDEN" });
    }
    expect(decidePage({ id: "1", role: "TRANSPORTER", status: "PENDING" }, ["TRANSPORTER"])).toEqual({ ok: false, redirectTo: "/pending" });
    expect(decidePage({ id: "1", role: "TRANSPORTER", status: "ACTIVE" }, ["DISTRIBUTOR"])).toEqual({ ok: false, redirectTo: "/transporter/requests" });
  });
});
