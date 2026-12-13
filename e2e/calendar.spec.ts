import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page
    .getByLabel("Email")
    .fill(process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local");
  await page
    .getByLabel("Password")
    .fill(process.env.INITIAL_ADMIN_PASSWORD ?? "ChangeMe123!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
});

test("invalid Calendar month falls back to the current month and keeps filters", async ({
  page,
}) => {
  await page.goto("/calendar");
  const month = page.getByRole("heading", {
    level: 2,
    name: /^[A-Za-z]+ \d{4}$/,
  });
  await expect(month).toBeVisible();
  const currentMonth = await month.innerText();

  const response = await page.goto("/calendar?month=2026-99&type=CLEAN");
  expect(response?.ok()).toBe(true);
  await expect(month).toHaveText(currentMonth);
  await expect(page.getByLabel("Filter by visit type")).toHaveValue("CLEAN");
});

test("scheduler creates and reviews linked chemical addition and cleaning visits", async ({
  page,
}) => {
  const menu = page.getByText("Menu", { exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Calendar", exact: true }).click();
  await page.goto("/calendar?month=2026-07&type=CLEAN");
  await expect(page.getByRole("heading", { name: "Calendar" })).toBeVisible();
  await page
    .getByRole("link", { name: "Schedule cleaning", exact: true })
    .first()
    .click();

  const dialog = page.locator(".fixed.inset-0");
  await expect(
    dialog.getByRole("heading", { name: "Schedule cleaning" }),
  ).toBeVisible();
  await expect(
    dialog.getByText(/Saving creates two linked visits/),
  ).toBeVisible();
  const buildingSearch = dialog.getByLabel("Find a building · Required");
  await expect(buildingSearch).toBeEnabled();
  await dialog.getByRole("option", { name: /100 Park Avenue/ }).click();
  await expect(buildingSearch).toHaveValue(/100 Park Avenue/);
  await expect(
    dialog.getByRole("radio", { name: "All towers at this building" }),
  ).toBeEnabled();
  await dialog.getByLabel("Chemical addition date").fill("2026-07-10");
  await expect(dialog.getByLabel("Cleaning date")).toHaveValue("2026-07-11");
  await dialog
    .getByText("3. Optional assignment and notes", { exact: true })
    .click();
  await dialog.getByLabel("Notes (optional)").fill("Calendar end-to-end test");
  await dialog
    .getByRole("button", {
      name: "Schedule chemical addition and cleaning",
    })
    .click();

  await expect(page).toHaveURL(
    /\/calendar\?month=2026-07&type=CLEAN&job=.*saved=1/,
  );
  await expect(
    page.locator(".label").getByText("Chemical addition", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".label").getByText("Cleaning", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("paragraph").filter({ hasText: "Calendar end-to-end test" }),
  ).toBeVisible();
  await expect(page.getByText(/Status: Planned/)).toHaveCount(2);
  await expect(
    page.locator('[data-color="BLUE"]').filter({ hasText: "Status: Planned" }),
  ).toHaveCount(2);

  const actualAdditionDate = page.getByLabel("Actual chemical addition date");
  await expect(actualAdditionDate).toHaveValue("");
  const recordingPosition = await actualAdditionDate.boundingBox();
  const editPosition = await page
    .locator("summary")
    .filter({ hasText: "Edit schedule" })
    .boundingBox();
  expect(recordingPosition!.y).toBeLessThan(editPosition!.y);
  await page.getByLabel("Actual chemical addition date").fill("2026-07-10");
  await page.getByRole("button", { name: "Record chemical addition" }).click();
  await expect(
    page.getByText("Status: Completed", { exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .locator('[data-color="GREEN"]')
      .filter({ hasText: "Status: Completed" }),
  ).toBeVisible();

  await expect(
    page.getByText(
      "Chemical addition recorded. Next: record cleaning when it’s finished.",
    ),
  ).toBeVisible();
  await expect(
    page.getByLabel("Actual cleaning date", { exact: true }),
  ).toHaveValue("");

  const towerChoices = page.locator('input[name="systemIds"]');
  await expect(towerChoices).toHaveCount(2);
  const remainingTower = (
    await towerChoices.nth(1).locator("..").innerText()
  ).trim();
  const firstTower = (
    await towerChoices.first().locator("..").innerText()
  ).trim();
  await towerChoices.first().check();
  await page.getByLabel("Actual cleaning date").fill("2026-07-12");
  await page.getByRole("button", { name: "Record selected cleanings" }).click();
  await expect(page.getByText("Cleaning recorded ✓")).toHaveCount(1);
  await expect(
    page.getByText("1 of 2 towers recorded", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(`Still to record: ${remainingTower}`, { exact: true }),
  ).toBeVisible();

  const remainingDate = page.getByLabel(/^Actual cleaning date for /);
  await expect(remainingDate).toHaveValue("");
  await remainingDate.fill("2026-07-13");
  await page
    .getByRole("button", { name: "Record cleaning", exact: true })
    .click();
  await expect(
    page.getByText("Cleaning recorded for all towers in this job."),
  ).toBeVisible();
  await expect(page).toHaveURL(/month=2026-07&type=CLEAN&job=/);
  const jobId = new URL(page.url()).searchParams.get("job");
  expect(jobId).toBeTruthy();

  await page
    .getByRole("link", { name: "Back to Calendar", exact: true })
    .click();
  await expect(page).toHaveURL("/calendar?month=2026-07&type=CLEAN");
  const monthSchedule = page.getByRole("region", {
    name: "July 2026 schedule",
  });
  await expect(
    monthSchedule.getByRole("link", { name: /100 Park Ave/ }).first(),
  ).toContainText("Towers:");
  for (const [day, tower] of [
    ["2026-07-12", firstTower],
    ["2026-07-13", remainingTower],
  ]) {
    await page.goto(
      `/calendar?month=2026-07&type=CLEAN&status=COMPLETED&day=${day}`,
    );
    const daySchedule = page.locator(".fixed.inset-0");
    const visit = daySchedule
      .locator(`a[href*="job=${jobId}"]`)
      .filter({ hasText: `Towers: ${tower}` })
      .filter({ hasText: "100 Park Ave" });
    await expect(visit).toContainText("100 Park Ave");
    await expect(visit).toContainText("Cleaning");
    await expect(visit).toContainText("Completed");
    await expect(visit).toContainText("Originally planned:");
  }
  await page.getByRole("link", { name: "Close day schedule" }).click();
  await page.setViewportSize({ width: 390, height: 750 });
  const agenda = page.getByRole("region", { name: "July 2026 agenda" });
  await expect(
    agenda
      .getByRole("link", {
        name: /Cleaning.*Completed.*100 Park Ave.*Towers:/,
      })
      .first(),
  ).toBeVisible();
});
