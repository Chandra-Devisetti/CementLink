import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomerTransportBlock } from "@/components/customer-transport-block";
import { DeliveriesView } from "@/components/deliveries-view";
import { deliveriesBack, deliveriesHref, parseFlag, poLinkFromDeliveries } from "@/lib/deliveries-nav";
import type { DeliveryRow } from "@/server/services/deliveries";

const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  poId: "po-1", poStatus: "ACCEPTED", qtyKg: 10000, providerName: "Anjani", city: "Pune", neededBy: "2099-01-01",
  request: null, needsTransport: true, atRisk: false, inTransit: false, ...over,
});
const view = (p: Partial<{ rows: DeliveryRow[]; total: number; active: Parameters<typeof deliveriesHref>[0]; page: number; limit: number }>) =>
  renderToStaticMarkup(createElement(DeliveriesView, { rows: [row()], total: 1, active: "all", page: 1, limit: 20, ...p }));

describe("deliveries hrefs", () => {
  it("keep ?flag, omit page 1", () => {
    expect(deliveriesHref("all")).toBe("/distributor/deliveries");
    expect(deliveriesHref("at_risk", 1)).toBe("/distributor/deliveries?flag=at_risk");
    expect(deliveriesHref("at_risk", 3)).toBe("/distributor/deliveries?flag=at_risk&page=3");
    expect(deliveriesHref("all", 2)).toBe("/distributor/deliveries?page=2");
  });
  it("Open PO carries from=deliveries and the chip", () => {
    expect(poLinkFromDeliveries("p1", "in_transit")).toBe("/distributor/pos/p1?from=deliveries&flag=in_transit");
    expect(poLinkFromDeliveries("p1", "all")).toBe("/distributor/pos/p1?from=deliveries");
  });
  it("PO back link returns to the chip; a junk flag falls back to plain Deliveries", () => {
    expect(deliveriesBack("needs_transport")).toEqual({ href: "/distributor/deliveries?flag=needs_transport", label: "Deliveries" });
    expect(deliveriesBack("<script>")).toEqual({ href: "/distributor/deliveries", label: "Deliveries" });
    expect(deliveriesBack(undefined).href).toBe("/distributor/deliveries");
    expect(parseFlag("bogus")).toBeUndefined();
  });
});

describe("DeliveriesView", () => {
  it("rows link to the PO with the active chip; chips and paging keep ?flag", () => {
    const html = view({ active: "at_risk", total: 45, page: 2, rows: [row({ needsTransport: false })] });
    expect(html).toContain('href="/distributor/pos/po-1?from=deliveries&amp;flag=at_risk"');
    expect(html).toContain('href="/distributor/deliveries?flag=at_risk"'); // Previous (page 1) and the chip
    expect(html).toContain('href="/distributor/deliveries?flag=at_risk&amp;page=3"'); // Next
  });
  it("hides Previous on page 1 and Next on the last page", () => {
    const first = view({ total: 45, page: 1 });
    expect(first).not.toContain("Previous");
    expect(first).toContain("Next");
    const last = view({ total: 45, page: 3 });
    expect(last).toContain("Previous");
    expect(last).not.toContain("Next");
    expect(view({ total: 5 })).not.toContain("Page 1 of");
  });
  it("past the end with total > 0 shows 'No more results', never the empty text", () => {
    const html = view({ rows: [], total: 45, page: 9, active: "needs_transport" });
    expect(html).toContain("No more results");
    expect(html).toContain('href="/distributor/deliveries?flag=needs_transport"');
    expect(html).not.toContain("No deliveries yet");
    expect(html).not.toContain("Nothing needs transport");
  });
  it("true empty (total 0) shows the empty text", () => {
    expect(view({ rows: [], total: 0 })).toContain("No deliveries yet");
  });
});

describe("CustomerTransportBlock tel link", () => {
  const block = (phone: string) => renderToStaticMarkup(createElement(CustomerTransportBlock, {
    transport: { state: "ARRANGED", transporterName: "Meena", vehicleNo: "TS09AB1234", driverName: "Ravi", driverPhone: phone, pickupDate: "2099-01-01" },
  }));
  it("links a 10-digit phone", () => expect(block("9876543210")).toContain('href="tel:9876543210"'));
  it("renders anything else as plain text", () => {
    for (const bad of ["98765", "98765432101", "+919876543210", '9876"><b>', "abcdefghij"]) {
      const html = block(bad);
      expect(html).not.toContain("tel:");
      expect(html).not.toContain("<a ");
    }
  });
});
