import { expect, type Page } from "@playwright/test";

export async function createNycTower(
  page: Page,
  name: string,
  legionellaResponsibility: "OUR_COMPANY" | "CUSTOMER" = "OUR_COMPANY",
) {
  await page.getByRole("link", { name: "Customers" }).click();
  await page
    .locator("summary")
    .filter({ hasText: "Add a new customer" })
    .click();
  const customerForm = page.locator("form").filter({
    has: page.getByRole("button", {
      name: "Continue to cooling tower details",
    }),
  });
  await customerForm.getByLabel("Customer name").fill(name);
  await customerForm.getByLabel("Street address").fill("410 Lifecycle Way");
  await customerForm.getByLabel("City").fill("New York");
  await customerForm.getByLabel("State").fill("NY");
  await customerForm.getByLabel("ZIP code").fill("10001");
  await customerForm
    .getByRole("button", { name: "Continue to cooling tower details" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Add cooling tower details" }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Tower name · Required" })
    .fill("CT-1");
  await page.getByText("Add manufacturer (optional)", { exact: true }).click();
  await page.getByLabel("Manufacturer (optional)").fill("Lifecycle Works");
  await page.getByLabel("Model number").fill("LC-500");
  await page.getByLabel("Serial number").fill(`SER-${Date.now()}`);
  await page
    .getByRole("textbox", { name: "Tower location · Required", exact: true })
    .fill("Roof, mechanical penthouse");
  await page.getByLabel("Cooling Tower Tonnage").fill("500");
  await page.getByLabel("Operating schedule").selectOption("YEAR_ROUND");
  await page
    .getByLabel("Responsible party")
    .selectOption(legionellaResponsibility);
  const jurisdiction = page.getByRole("combobox", {
    name: /Tower jurisdiction/,
  });
  await expect(async () => {
    await jurisdiction.selectOption({ label: "New York, NY" });
    await expect(
      page.getByText("NYC Chapter 8 and NYS Part 4 apply."),
    ).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(
    page.getByText(/Using:.*NYC Chapter 8 2026 \+ NYS Part 4/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create cooling tower" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Cooling tower created. Record the first verified real-world event to calculate its compliance requirements.",
  );
  return page.url().split("?")[0];
}
