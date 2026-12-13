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

  await page.goto("/towers");
  await page
    .locator("article[data-action-label]")
    .first()
    .getByRole("link", { name: /^Open / })
    .click();
  await expect(page).toHaveURL(/\/systems\//);
});

test("tower details uses focused role-aware views", async ({ page }) => {
  const towerHeader = page
    .locator("main header")
    .filter({ has: page.getByRole("heading", { level: 1 }) });
  const towerHeading = await towerHeader
    .getByRole("heading", { level: 1 })
    .innerText();
  const towerAddress = await towerHeader.locator("p").innerText();
  await expect(
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Towers", exact: true }),
  ).toHaveAttribute("aria-current", "location");
  await expect(
    page.getByRole("heading", { name: "Next required actions" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Recent activity" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Compliance snapshot" }),
  ).toHaveCount(0);
  await expect(page.getByText("More tower information")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Record completed cleaning" }),
  ).toHaveCount(0);

  const recordButton = page.getByRole("button", {
    name: "Record completed work",
  });
  await recordButton.click();
  const drawer = page.getByRole("dialog", { name: "Record completed work" });
  await expect(drawer).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "Inspection" }),
  ).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Cleaning" })).toBeVisible();
  const moreEvents = drawer.getByText("Less common completed work", {
    exact: true,
  });
  await moreEvents.focus();
  await expect(moreEvents).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    drawer.getByRole("button", {
      name: "Confirm owner-managed bacteriological sample",
    }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await drawer.getByRole("button", { name: "Inspection" }).click();
  const saveEvent = drawer.getByRole("button", { name: /^Save / });
  const cancel = drawer.getByRole("button", { name: "Cancel", exact: true });
  await expect(saveEvent).toHaveClass(/btn-primary/);
  await expect(cancel).not.toHaveClass(/btn-primary/);
  await expect(drawer.getByText(/^Before saving —/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(recordButton).toBeFocused();

  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "All required work" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Record completed cleaning" }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Compliance records" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Compliance snapshot" }),
  ).toHaveCount(0);

  const towerNavigation = page.getByRole("navigation", {
    name: "Tower workspace",
  });
  await towerNavigation
    .getByRole("link", { name: "Tower details", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Tower location" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Who handles each service" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Equipment details" }),
  ).toBeVisible();

  await page
    .getByRole("link", { name: "Tower settings", exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("heading", { name: "Tower operation pattern" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Current rule assignment" }),
  ).toBeVisible();
  await expect(towerHeader.getByRole("heading", { level: 1 })).toHaveText(
    towerHeading,
  );
  await expect(towerHeader.locator("p")).toHaveText(towerAddress);
});

test("samples prioritize action and expose clear status views", async ({
  page,
}) => {
  await page.goto("/samples");
  await expect(
    page.getByRole("heading", { name: "Sample results", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Enter results/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("link", { name: /Responsibility needed/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Waiting externally/ }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /Completed/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /All samples/ })).toHaveCount(0);
  await expect(
    page.getByRole("searchbox", {
      name: "Find a customer, facility, tower, or job",
    }),
  ).toBeVisible();

  await page.goto("/samples?q=no-matching-tower&workflowNotice=Record+saved");
  await expect(page.getByText("Record saved", { exact: true })).toBeVisible();
  await expect(page.getByText("No samples match this view")).toBeVisible();
  await expect(
    page.getByText("Continue with the next sample below."),
  ).toHaveCount(0);
});

test("records are ordered by completed event date, newest first", async ({
  page,
}) => {
  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  const dates = await page
    .locator("#regulatory-events time")
    .evaluateAll((items) =>
      items.map((item) => item.getAttribute("datetime") || ""),
    );

  expect(dates).toEqual([...dates].sort((a, b) => b.localeCompare(a)));
});

test("record entry stays readable on a narrow phone in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 680 });
  await page.getByRole("button", { name: "Record completed work" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("button", { name: "Inspection" }).click();
  const date = drawer.getByLabel(/Inspection completion date/);
  const save = drawer.getByRole("button", { name: "Save inspection" });
  await expect(date).toBeFocused();
  for (const theme of ["light", "dark"]) {
    await page.locator("html").evaluate((root, value) => {
      root.dataset.theme = value;
    }, theme);
    await expect(date).toHaveCSS("font-size", "16px");
    await expect(date).toHaveCSS("outline-width", "2px");
    for (const control of [
      date,
      save,
      drawer.getByRole("button", { name: "Close event recorder" }),
    ]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(48);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    }
  }
});
