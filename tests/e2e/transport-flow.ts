import { expect, type Page } from "@playwright/test";

const ORIGIN = `http://localhost:${process.env.E2E_PORT ?? process.env.PORT ?? "3100"}`;

/**
 * V22e: the strict dispatch gate needs an ACCEPTED transport request. Giri (distributor page) requests Meena Transports for the PO,
 * Meena (transporter page) accepts, all through the API. Returns the transport request id.
 */
export async function arrangeAcceptedTransport(giri: Page, meena: Page, poId: string, vehicleNo = "TS09AB1234"): Promise<string> {
  const origin = new URL(giri.url()).origin || ORIGIN;
  const headers = { origin };
  const dir = await giri.request.get("/api/directory/transporters?limit=50");
  expect(dir.status()).toBe(200);
  const rows = (await dir.json()).data as Array<{ id: string; businessName: string }>;
  const meenaRow = rows.find((r) => r.businessName === "Meena Transports");
  expect(meenaRow).toBeTruthy();
  const pickupDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const created = await giri.request.post(`/api/pos/${poId}/transport-requests`, {
    headers,
    data: { transporterId: meenaRow!.id, vehicleNo, driverName: "Ravi Kumar", driverPhone: "9876543210", pickupDate },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()).data as { id: string };
  const accepted = await meena.request.post(`/api/transport-requests/${id}/accept`, { headers, data: { version: 0 } });
  expect(accepted.status()).toBe(200);
  return id;
}

/** PO id from a provider PO page URL. */
export const poIdFromUrl = (url: string): string => url.split("/").pop()!.split("?")[0];
