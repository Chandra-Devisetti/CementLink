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

const ADDRESS = `Plot 22, Accept Lane ${Date.now()}`;

test("V22d: Meena rejects with a reason, Giri re-requests, Meena accepts, Giri sees it locked", async ({ browser }) => {
  test.setTimeout(90_000);
  const ramu = await login(browser, "ramu@example.com", { width: 360, height: 740 });
  await ramu.goto("/customer/orders/new");
  await ramu.getByLabel("Distributor").selectOption({ label: "Giri Traders" });
  await ramu.getByLabel("Total quantity (tonnes)").fill("14");
  await ramu.getByRole("button", { name: "Add provider" }).click();
  await ramu.getByLabel("Provider 1", { exact: true }).selectOption({ label: "Anjani Cement" });
  await ramu.getByLabel("Tonnes for provider 1").fill("14");
  await ramu.getByLabel("Needed by").fill(future());
  await ramu.getByLabel("Delivery address").fill(ADDRESS);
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
  await anjani.getByRole("link", { name: /^14 t - Giri Traders Placed/ }).first().click();
  await expect(anjani).toHaveURL(/\/provider\/orders\/[\w-]+$/);
  const poUrl = anjani.url().replace("/provider/orders/", "/distributor/pos/");
  await anjani.getByRole("button", { name: "Accept" }).click();
  await expect(anjani.getByRole("button", { name: "Mark dispatched" })).toBeVisible();

  const request = async () => {
    await giri.goto(poUrl);
    const card = giri.getByRole("region", { name: "Transport" });
    await card.getByRole("button", { name: /^Request (transport|another transporter)$/ }).click();
    await card.getByLabel("Transporter").selectOption({ label: "Meena Transports, Pune" });
    await card.getByLabel("Vehicle no").fill("ts 09 ab 1234");
    await card.getByLabel("Driver name").fill("Ravi Kumar");
    await card.getByLabel("Driver phone").fill("9876543210");
    await card.getByLabel("Pickup date").fill(future());
    await card.getByRole("button", { name: "Send request" }).click();
    await expect(card.getByText("Requested", { exact: true })).toBeVisible();
    return card;
  };
  await request();

  const meena = await login(browser, "meena@example.com", { width: 360, height: 740 });
  await meena.goto("/transporter/requests");
  await expect(meena.getByText(/^New \(\d+\)$/)).toBeVisible();
  const mine = () => meena.getByRole("listitem").filter({ hasText: ADDRESS });
  await expect(mine()).toBeVisible();
  const ref = ((await mine().getByRole("listitem").count()) === 0 ? await mine().locator("p").first().innerText() : "").match(/PO #(\w+)/)?.[1] as string;
  expect(ref).toBeTruthy();
  // Rejected cards drop the address, so later steps find the card by its PO reference.
  const byRef = () => meena.getByRole("listitem").filter({ hasText: `PO #${ref}` });
  expect(await meena.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(mine()).not.toContainText(/rate|invoice|payment|@example\.com|Ramu/i);

  await mine().getByRole("button", { name: "Reject" }).click();
  await mine().getByRole("button", { name: "Reject request" }).click();
  await expect(mine().getByText("Give a reason so the distributor can re-plan")).toBeVisible();
  await mine().getByLabel("Reason").fill("No truck free that day");
  await mine().getByRole("button", { name: "Reject request" }).click();
  await expect(meena.getByRole("listitem").filter({ hasText: ADDRESS })).toHaveCount(0);
  await meena.getByRole("button", { name: "Past" }).click();
  await expect(byRef()).toContainText("No truck free that day");
  await expect(byRef()).not.toContainText(/Accept Lane/);

  await giri.goto(poUrl);
  await expect(giri.getByRole("region", { name: "Transport" }).getByText(/rejected: No truck free that day/)).toBeVisible();
  await request();

  await meena.reload();
  await mine().getByRole("button", { name: "Accept" }).click();
  await expect(mine().getByText("Accept PO #", { exact: false })).toBeVisible();
  await mine().getByRole("button", { name: "Confirm accept" }).click();
  await expect(meena.getByRole("listitem").filter({ hasText: ADDRESS })).toHaveCount(0);
  await meena.getByRole("button", { name: "Accepted" }).click();
  await expect(mine()).toContainText("Accepted");

  await giri.goto(poUrl);
  const card = giri.getByRole("region", { name: "Transport" });
  await expect(card.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(card.getByText(/Locked once accepted/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Edit details" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Cancel request" })).toHaveCount(0);
});
