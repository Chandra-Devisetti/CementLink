import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "@/server/db/schema";
import { assertRole } from "@/server/auth/assert-role";
import { cancelOrder, createOrder, deliverOrder, getOrder, listOrders } from "@/server/services/orders";
import { getPo, listPos } from "@/server/services/pos";
import { seedDemo } from "../../scripts/seed";
import { makeTestDb } from "./helpers";

let h: Awaited<ReturnType<typeof makeTestDb>>;
beforeAll(async () => {
  h = await makeTestDb();
  await seedDemo(h.db, "Passw0rd!x");
});
afterAll(() => h.cleanup());

const as = (role: string) => ({ id: "u-x", role, status: "ACTIVE", email: "x@x.com", name: "x" }) as unknown as User;
const forbidden = (p: Promise<unknown> | (() => unknown)) =>
  (typeof p === "function" ? Promise.resolve().then(p) : p).then(
    () => "resolved",
    (e) => `${e.code}:${e.httpStatus}`,
  );

describe("V22a fail-closed roles", () => {
  it("assertRole allows named roles only", () => {
    expect(() => assertRole(as("CUSTOMER"), "CUSTOMER")).not.toThrow();
    expect(() => assertRole(as("TRANSPORTER"), "CUSTOMER", "DISTRIBUTOR")).toThrow(/Not allowed/);
    expect(() => assertRole(as("BOGUS"), "CUSTOMER")).toThrow(/Not allowed/);
  });

  for (const role of ["TRANSPORTER", "BOGUS", "ADMIN"]) {
    it(`pos.ts rejects ${role} with 403 FORBIDDEN`, async () => {
      expect(await forbidden(listPos(h.db, as(role), { page: 1, limit: 10 }))).toBe("FORBIDDEN:403");
      expect(await forbidden(getPo(h.db, as(role), "p1"))).toBe("FORBIDDEN:403");
    });

    it(`orders.ts rejects ${role} with 403 FORBIDDEN at every entry`, async () => {
      const a = as(role);
      expect(await forbidden(listOrders(h.db, a, { page: 1, limit: 10 }))).toBe("FORBIDDEN:403");
      expect(await forbidden(getOrder(h.db, a, "o1"))).toBe("FORBIDDEN:403");
      expect(await forbidden(createOrder(h.db, a, { allocations: [], distributorId: "d" } as never))).toBe("FORBIDDEN:403");
      expect(await forbidden(cancelOrder(h.db, a, "o1"))).toBe("FORBIDDEN:403");
      expect(await forbidden(deliverOrder(h.db, a, "o1"))).toBe("FORBIDDEN:403");
    });
  }

  it("still serves the real roles", async () => {
    const ok = (role: string) => listPos(h.db, as(role), { page: 1, limit: 10 });
    for (const r of ["CUSTOMER", "DISTRIBUTOR", "PROVIDER"]) await expect(ok(r)).resolves.toMatchObject({ total: 0 });
    for (const r of ["CUSTOMER", "DISTRIBUTOR"]) await expect(listOrders(h.db, as(r), { page: 1, limit: 10 })).resolves.toBeDefined();
  });
});
