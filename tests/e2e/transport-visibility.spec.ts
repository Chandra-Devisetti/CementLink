import { expect, test, type Browser, type Page } from "@playwright/test";
import { poIdFromUrl } from "./transport-flow";

const DEMO = "DemoPass123!";

async function login(browser: Browser, email: string, viewport = { width: 360, height: 740 }): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(DEMO);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  return page;
}

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("V22f: Ramu sees 'being arranged' then details; Giri's Needs transport clears after request", async ({ browser }) => {
  test.setTimeout(120_000);
  const ramu = await login(browser, "ramu@example.com");
  await ramu.goto("/customer/orders/new");
  await ramu.getByLabel("Distributor").selectOption({ label: "Giri Traders" });
  await ramu.getByLabel("Total quantity (tonnes)").fill("17.25");
  await ramu.getByRole("button", { name: "Add provider" }).click();
  await ramu.getByLabel("Provider 1", { exact: true }).selectOption({ label: "Anjani Cement" });
  await ramu.getByLabel("Tonnes for provider 1").fill("17.25");
  await ramu.getByLabel("Needed by").fill(future(6));
  await ramu.getByLabel("Delivery address").fill(`Plot 7, Visibility Lane ${Date.now()}`);
  await ramu.getByLabel("City").fill("Hyderabad");
  await ramu.getByLabel("Pincode").fill("500004");
  await ramu.getByRole("button", { name: "Place order" }).click();
  await expect(ramu).toHaveURL(/\/customer\/orders\/(?!new$)[\w-]+$/);
  const orderUrl = ramu.url();

  const giri = await login(browser, "giri@example.com");
  await giri.goto(orderUrl.replace("/customer/", "/distributor/"));
  await giri.getByLabel("Select draft 1").check();
  await giri.getByRole("button", { name: "Place selected (1)" }).click();
  await giri.getByRole("button", { name: "Confirm place" }).click();
  await expect(giri.getByText("POs placed", { exact: true })).toBeVisible();

  const anjani = await login(browser, "anjani@example.com", { width: 1280, height: 800 });
  await anjani.goto("/provider/orders");
  await anjani.getByRole("link", { name: /^17\.25 t - Giri Traders Placed/ }).first().click();
  await expect(anjani).toHaveURL(/\/provider\/orders\/[\w-]+$/);
  const poId = poIdFromUrl(anjani.url());
  await anjani.getByRole("button", { name: "Accept" }).click();
  await expect(anjani.getByRole("button", { name: "Mark dispatched" })).toBeVisible();

  // Customer: no transport yet.
  await ramu.goto(orderUrl);
  await expect(ramu.getByText("Transport being arranged")).toBeVisible();
  expect(await noOverflow(ramu)).toBe(true);

  // Distributor: Deliveries nav + Needs transport chip.
  await giri.goto("/distributor/orders");
  await giri.getByRole("link", { name: "Deliveries" }).first().click();
  await expect(giri).toHaveURL(/\/distributor\/deliveries$/);
  await giri.getByRole("link", { name: "Needs transport" }).click();
  const row = () => giri.getByRole("listitem").filter({ hasText: "17.25 t" });
  await expect(row()).toBeVisible();
  expect(await noOverflow(giri)).toBe(true);
  await row().getByRole("link", { name: "Request transport" }).click();
  await expect(giri).toHaveURL(new RegExp(`/distributor/pos/${poId}`));

  const dir = await giri.request.get("/api/directory/transporters?limit=50");
  const meenaRow = ((await dir.json()).data as Array<{ id: string; businessName: string }>).find((r) => r.businessName === "Meena Transports");
  const origin = new URL(giri.url()).origin;
  const created = await giri.request.post(`/api/pos/${poId}/transport-requests`, {
    headers: { origin },
    data: { transporterId: meenaRow!.id, vehicleNo: "TS09VZ4545", driverName: "Suresh Babu", driverPhone: "9123456780", pickupDate: future(3) },
  });
  expect(created.status()).toBe(201);
  const { id: requestId } = (await created.json()).data as { id: string };

  // Needs transport clears; request shows under All.
  await giri.goto("/distributor/deliveries?flag=needs_transport");
  await expect(giri.getByRole("listitem").filter({ hasText: "17.25 t" })).toHaveCount(0);
  await giri.goto("/distributor/deliveries");
  await expect(row()).toContainText("TS09VZ4545");

  // Requested only: customer still sees "being arranged", no vehicle.
  await ramu.goto(orderUrl);
  await expect(ramu.getByText("Transport being arranged")).toBeVisible();
  await expect(ramu.getByText("TS09VZ4545")).toHaveCount(0);

  const meena = await login(browser, "meena@example.com");
  const accepted = await meena.request.post(`/api/transport-requests/${requestId}/accept`, { headers: { origin }, data: { version: 0 } });
  expect(accepted.status()).toBe(200);

  await ramu.goto(orderUrl);
  const block = ramu.getByRole("region", { name: "Transport" });
  await expect(block).toContainText("Meena Transports");
  await expect(block).toContainText("TS09VZ4545");
  await expect(block).toContainText("Suresh Babu");
  await expect(block.getByRole("link", { name: "9123456780" })).toHaveAttribute("href", "tel:9123456780");
  expect(await noOverflow(ramu)).toBe(true);
});
