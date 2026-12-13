import { expect, test } from "@playwright/test";

test("private import and export require a signed-in user", async ({
  request,
}) => {
  const options = { maxRedirects: 0 };
  for (const response of [
    await request.get("/api/export/planning", options),
    await request.post("/api/import/legacy-excel/confirm", options),
  ]) {
    expect(response.status()).toBe(307);
    expect(response.headers().location).toMatch(/\/login$/);
  }
});

test("read-only users do not see Settings in either menu", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("demo@towertrack.local");
  await page.getByLabel("Password").fill("DemoOnly123!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
  const desktop = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(desktop.getByRole("link", { name: "Customers" })).toBeVisible();
  await expect(
    desktop.getByRole("link", { name: "Settings", exact: true }),
  ).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 640 });
  await page.getByText("Menu", { exact: true }).click();
  const mobile = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(mobile.getByRole("link", { name: "Customers" })).toBeVisible();
  await expect(
    mobile.getByRole("link", { name: "Settings", exact: true }),
  ).toHaveCount(0);
});

test("administrator manages user access and roles", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/login");
  await page
    .getByLabel("Email")
    .fill(process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local");
  await page
    .getByLabel("Password")
    .fill(process.env.INITIAL_ADMIN_PASSWORD ?? "ChangeMe123!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.goto("/admin");

  const email = `managed-user-${Date.now()}@towertrack.local`;
  const management = page.getByRole("region", { name: "User management" });
  await management.getByText("Add a user", { exact: true }).click();
  const createForm = management.locator("form").first();
  await createForm.getByLabel("Full name").fill("Managed User");
  await createForm.getByLabel("Email address").fill(email);
  await createForm.getByLabel("Initial password").fill("Temporary123!");
  await createForm.getByRole("combobox").selectOption("OPERATIONS_MANAGER");
  await createForm.getByRole("button", { name: "Create user" }).click();

  await expect(
    page.getByText("User account created successfully."),
  ).toBeVisible();
  let row = page.locator("tr").filter({ hasText: email });
  await expect(row.getByText("Active", { exact: true })).toBeVisible();

  const manager = await browser.newPage({ baseURL });
  try {
    await manager.goto("/login");
    await manager.getByLabel("Email").fill(email);
    await manager.getByLabel("Password").fill("Temporary123!");
    await manager.getByRole("button", { name: "Sign in" }).click();
    await expect(manager).toHaveURL("/");
    const nav = manager.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav.getByRole("link", { name: "Customers" })).toBeVisible();
    await expect(
      nav.getByRole("link", { name: "Settings", exact: true }),
    ).toHaveCount(0);
  } finally {
    await manager.close();
  }

  await row.getByRole("combobox").selectOption("READ_ONLY");
  await row.getByRole("button", { name: "Save role" }).click();
  await expect(page.getByText("User role updated successfully.")).toBeVisible();
  row = page.locator("tr").filter({ hasText: email });
  await expect(row.getByRole("combobox")).toHaveValue("READ_ONLY");

  await row.getByRole("button", { name: "Disable" }).click();
  await expect(
    page.getByText("User account disabled successfully."),
  ).toBeVisible();
  row = page.locator("tr").filter({ hasText: email });
  await expect(row.getByText("Disabled", { exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Reactivate" }).click();
  await expect(
    page.getByText("User account reactivated successfully."),
  ).toBeVisible();
  row = page.locator("tr").filter({ hasText: email });
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
});
