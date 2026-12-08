import { expect, test, type Browser, type Page } from "@playwright/test";

const DEMO = "DemoPass123!";

async function login(browser: Browser, email: string, viewport = { width: 1280, height: 800 }): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(DEMO);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  return page;
}

const future = () => new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);

test("V22c: Giri requests Meena, edits, cancels, re-requests on an accepted PO", async ({ browser }) => {
  const ramu = await login(browser, "ramu@example.com", { width: 360, height: 740 });
  await ramu.goto("/customer/orders/new");
  await ramu.getByLabel("Distributor").selectOption({ label: "Giri Traders" });
  await ramu.getByLabel("Total quantity (tonnes)").fill("13");
  await ramu.getByRole("button", { name: "Add provider" }).click();
  await ramu.getByLabel("Provider 1", { exact: true }).selectOption({ label: "Anjani Cement" });
  await ramu.getByLabel("Tonnes for provider 1").fill("13");
  await ramu.getByLabel("Needed by").fill(future());
  await ramu.getByLabel("Delivery address").fill("Plot 13, Transport Lane");
  await ramu.getByLabel("City").fill("Hyderabad");
  await ramu.getByLabel("Pincode").fill("500004");
  await ramu.getByRole("button", { name: "Place order" }).click();
  await expect(ramu).toHaveURL(/\/customer\/orders\/(?!new$)[\w-]+$/);
  const orderId = ramu.url().split("/").pop() as string;

  const giri = await login(browser, "giri@example.com", { width: 360, height: 740 });
  await giri.goto(`/distributor/orders/${orderId}`);
  await giri.getByLabel("Select draft 1").check();
  await giri.getByRole("button", { name: "Place selected (1)" }).click();
  await giri.getByRole("button", { name: "Confirm place" }).click();
  await expect(giri.getByText("POs placed", { exact: true })).toBeVisible();

  const anjani = await login(browser, "anjani@example.com");
  await anjani.goto("/provider/orders");
  await anjani.getByRole("link", { name: /^13 t - Giri Traders Placed/ }).first().click();
  await expect(anjani).toHaveURL(/\/provider\/orders\/[\w-]+$/);
  const poUrl = anjani.url().replace("/provider/orders/", "/distributor/pos/");
  await anjani.getByRole("button", { name: "Accept" }).click();
  await expect(anjani.getByRole("button", { name: "Mark dispatched" })).toBeVisible();

  await giri.goto(poUrl);
  const card = giri.getByRole("region", { name: "Transport" });
  await expect(card.getByText("Provider accepted. Arrange transport so they can dispatch.")).toBeVisible();
  await card.getByRole("button", { name: "Request transport" }).click();
  await expect(card.getByRole("button", { name: "Send request" })).toBeDisabled();
  await card.getByLabel("Transporter").selectOption({ label: "Meena Transports, Pune" });
  await card.getByLabel("Vehicle no").fill("ts 09 ab 1234");
  await card.getByLabel("Driver name").fill("Ravi Kumar");
  await card.getByLabel("Driver phone").fill("9876543210");
  await card.getByLabel("Pickup date").fill(new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10));
  await expect(card.getByText(/After needed-by/)).toBeVisible();
  await card.getByRole("button", { name: "Send request" }).click();
  await expect(card.getByText("Requested", { exact: true })).toBeVisible();
  await expect(card.getByText("TS09AB1234")).toBeVisible();
  expect(await giri.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await card.getByRole("button", { name: "Edit details" }).click();
  await card.getByLabel("Driver name").fill("Suresh Rao");
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByText("Suresh Rao")).toBeVisible();

  await card.getByRole("button", { name: "Cancel request" }).click();
  await card.getByRole("button", { name: "Confirm cancel" }).click();
  await expect(card.getByText(/^Cancelled on /).first()).toBeVisible();

  await card.getByRole("button", { name: "Request transport" }).click();
  await card.getByLabel("Transporter").selectOption({ label: "Meena Transports, Pune" });
  await card.getByRole("button", { name: "Send request" }).click();
  await expect(card.getByText("Requested", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Edit details" })).toBeVisible();
});
