import { expect, test, type Browser, type Page } from "@playwright/test";

import { arrangeAcceptedTransport, poIdFromUrl } from "./transport-flow";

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

test("V22h: Ramu records manual UPI payments at 360px -> invoice PAID, Giri sees the receipts", async ({ browser }) => {
  const ramu = await login(browser, "ramu@example.com", { width: 360, height: 740 });
  await ramu.goto("/customer/orders/new");
  await ramu.getByLabel("Distributor").selectOption({ label: "Giri Traders" });
  await ramu.getByLabel("Total quantity (tonnes)").fill("3");
  await ramu.getByRole("button", { name: "Add provider" }).click();
  await ramu.getByLabel("Provider 1", { exact: true }).selectOption({ label: "Anjani Cement" });
  await ramu.getByLabel("Tonnes for provider 1").fill("3");
  await ramu.getByLabel("Needed by").fill(future());
  await ramu.getByLabel("Delivery address").fill("Plot 22, Manual Pay Lane");
  await ramu.getByLabel("City").fill("Hyderabad");
  await ramu.getByLabel("Pincode").fill("500005");
  await ramu.getByRole("button", { name: "Place order" }).click();
  await expect(ramu).toHaveURL(/\/customer\/orders\/(?!new$)[\w-]+$/);
  const orderId = ramu.url().split("/").pop() as string;

  const giri = await login(browser, "giri@example.com");
  await giri.goto(`/distributor/orders/${orderId}`);
  await giri.getByLabel("Select draft 1").check();
  await giri.getByRole("button", { name: "Place selected (1)" }).click();
  await giri.getByRole("button", { name: "Confirm place" }).click();
  await expect(giri.getByText("POs placed", { exact: true })).toBeVisible();

  const anjani = await login(browser, "anjani@example.com");
  await anjani.goto("/provider/orders");
  await anjani.getByRole("link", { name: /^3 t - Giri Traders Placed/ }).first().click();
  await anjani.getByRole("button", { name: "Accept" }).click();
  await expect(anjani.getByRole("button", { name: "Mark dispatched" })).toBeDisabled();
  await arrangeAcceptedTransport(giri, await login(browser, "meena@example.com"), poIdFromUrl(anjani.url()));
  await anjani.reload();
  await anjani.getByRole("button", { name: "Mark dispatched" }).click();
  await expect(anjani.getByRole("heading", { name: "New invoice" })).toBeVisible();

  await giri.goto(`/distributor/orders/${orderId}`);
  await giri.getByRole("button", { name: "Mark delivered" }).click();
  await giri.getByRole("button", { name: "Confirm delivered" }).click();
  await expect(giri.getByText("Delivered", { exact: true })).toBeVisible();

  // Giri invoices: 4 t x Rs 6,500 = ₹19,500.00.
  const no = `C22H-${Date.now()}`;
  const form = giri.getByRole("form", { name: "Customer invoice" });
  await form.getByLabel("Invoice no.").fill(no);
  await form.getByLabel("Rate per tonne (Rs)").fill("6500");
  await expect(form.getByText(/= ₹19,500\.00/)).toBeVisible();
  await form.getByRole("button", { name: "Save invoice" }).click();
  await expect(giri.getByText(`Customer invoice ${no}`)).toBeVisible();
  await giri.getByRole("button", { name: "Send payment request" }).click();
  await expect(giri.getByText("Payment requested")).toBeVisible();

  // Ramu records two manual payments on the Payments tab (360px). Online Pay is not offered once a partial exists.
  await ramu.goto("/customer/payments");
  const pay = ramu.getByRole("form", { name: `Record payment for ${no}` });
  expect(await ramu.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await pay.getByLabel("Amount (Rs)").fill("20000");
  await expect(pay.getByText("Max ₹19,500.00")).toBeVisible();
  await pay.getByLabel("Amount (Rs)").fill("10000");
  await pay.getByLabel("Mode").selectOption("UPI");
  await pay.getByLabel("Reference (optional)").fill("UTR-E2E-1");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(ramu.getByRole("list", { name: "Payments made" }).getByText(/UPI - UTR-E2E-1/)).toBeVisible();
  await ramu.goto("/customer/invoices");
  await expect(ramu.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
  await ramu.goto("/customer/payments");
  const pay2 = ramu.getByRole("form", { name: `Record payment for ${no}` });
  await pay2.getByLabel("Amount (Rs)").fill("9500");
  await pay2.getByLabel("Mode").selectOption("CASH");
  await pay2.getByRole("button", { name: "Record payment" }).click();
  await expect(ramu.getByRole("form", { name: `Record payment for ${no}` })).toHaveCount(0);
  await ramu.goto(`/customer/orders/${orderId}`);
  await expect(ramu.getByText("Paid", { exact: true }).first()).toBeVisible();

  await giri.goto("/distributor/payments");
  const receipts = giri.getByRole("list", { name: "Customer receipts" });
  await expect(receipts.getByText(/UPI - UTR-E2E-1/)).toBeVisible();
  await expect(receipts.getByText(/CASH/)).toBeVisible();
  await giri.goto(`/distributor/orders/${orderId}`);
  await expect(giri.getByText("Paid", { exact: true }).first()).toBeVisible();
});
