import { describe, expect, it, vi } from "vitest";

const cfg = { PAYMENT_GATEWAY: "razorpay", E2E: undefined, VERCEL: undefined, NODE_ENV: "test", APP_URL: "http://localhost:3000", RAZORPAY_KEY_ID: undefined, RAZORPAY_KEY_SECRET: undefined, RAZORPAY_WEBHOOK_SECRET: undefined };
vi.mock("@/server/config", () => ({ getConfig: () => cfg }));

describe("onlinePaymentsAvailable", () => {
  it("is false when getGateway() would throw (Razorpay not configured), true with a test-key config", async () => {
    const gw = await import("@/server/payments/gateway");
    expect(() => gw.getGateway()).toThrow();
    expect(gw.onlinePaymentsAvailable()).toBe(false);
    Object.assign(cfg, { RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "s", RAZORPAY_WEBHOOK_SECRET: "w" });
    expect(gw.onlinePaymentsAvailable()).toBe(true);
    Object.assign(cfg, { RAZORPAY_KEY_ID: "rzp_live_abc" });
    expect(gw.onlinePaymentsAvailable()).toBe(false);
  });
});
