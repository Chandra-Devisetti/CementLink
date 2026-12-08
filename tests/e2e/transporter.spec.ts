import { expect, test } from "@playwright/test";

test("register transporter -> pending -> admin approves -> /transporter/requests empty state", async ({ page }) => {
  const stamp = Date.now();
  const email = `trans-${stamp}@example.com`;
  const name = `Trans${stamp}`;
  await page.goto("/register");
  await page.getByLabel("Transporter").check();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Phone").fill("9876543299");
  await page.getByLabel("Business name").fill(`${name} Logistics`);
  await page.getByLabel("City").fill("Pune");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/pending$/);
  await expect(page.getByRole("heading", { name: "Waiting for admin approval" })).toBeVisible();
  await page.goto("/transporter/requests");
  await expect(page).toHaveURL(/\/pending$/);
  await page.getByRole("button", { name: "Log out" }).click();

  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("AdminPass123!");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.getByRole("button", { name: `Approve ${name}` }).click();
  await expect(page.getByRole("button", { name: `Approve ${name}` })).toHaveCount(0);
  await page.getByRole("button", { name: "Log out" }).click();

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/transporter\/requests$/);
  await expect(page.getByRole("heading", { name: "Transport requests" })).toBeVisible();
  await expect(page.getByText("No transport requests yet")).toBeVisible();

  await page.goto("/distributor");
  await expect(page).toHaveURL(/\/transporter\/requests$/);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/transporter\/requests$/);
});

test("other roles are sent away from /transporter/requests; anonymous goes to login", async ({ page }) => {
  await page.goto("/transporter/requests");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill("giri@example.com");
  await page.getByLabel("Password").fill(process.env.DEMO_SEED_PASSWORD ?? "DemoPass123!");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/distributor$/);
  await page.goto("/transporter/requests");
  await expect(page).toHaveURL(/\/distributor$/);
});
