import { expect, test, type Locator, type Page } from "@playwright/test";
import { createNycTower } from "./create-nyc-tower";

test.describe.configure({ timeout: 240_000 });

async function login(page: Page) {
  await page.goto("/login");
  await page
    .getByLabel("Email")
    .fill(process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local");
  await page
    .getByLabel("Password")
    .fill(process.env.INITIAL_ADMIN_PASSWORD ?? "ChangeMe123!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
}

async function waitForSavedRecord(page: Page) {
  await expect(page.locator("#record-event")).toHaveCount(0);
}

async function saveRecorder(
  page: Page,
  configure: (form: Locator) => Promise<void>,
) {
  const form = page.locator("#record-event form");
  await form.getByText("Add notes (optional)", { exact: true }).click();
  await configure(form);
  await form.getByRole("button", { name: /^Save / }).click();
  await waitForSavedRecord(page);
}

async function recordEvent(
  page: Page,
  button: string,
  date: string,
  notes: string,
  configure?: (form: Locator) => Promise<void>,
) {
  const recorder = page.locator("#record-event");
  const eventButton = recorder.getByRole("button", { name: button });
  const moreActions = recorder.getByText("Less common completed work", {
    exact: true,
  });
  if (!(await recorder.isVisible())) {
    const openRecorder = page.getByRole("button", {
      name: "Record completed work",
    });
    await openRecorder.click();
    await expect(recorder).toBeVisible();
  }
  await expect(moreActions).toBeVisible();
  if (!(await eventButton.isVisible())) {
    await moreActions.click();
  }
  await expect(eventButton).toBeVisible();
  await eventButton.click();
  await expect(recorder.getByLabel(/date.*Required/)).toBeVisible();
  await saveRecorder(page, async (form) => {
    await form.getByLabel(/date.*Required/).fill(date);
    await form.getByLabel("Notes").fill(notes);
    if (configure) await configure(form);
  });
}

async function openAdvancedRequirements(page: Page) {
  const summary = page.getByText("Reporting and advanced requirement details", {
    exact: true,
  });
  const advanced = summary.locator("..");
  if ((await advanced.getAttribute("open")) === null) await summary.click();
  return advanced;
}

async function submitReport(page: Page, reportType: string, date: string) {
  const form = page.locator(
    `form:has(input[name="reportType"][value="${reportType}"])`,
  );
  if (reportType !== "PORTAL_SAMPLE_DATE") {
    const advanced = await openAdvancedRequirements(page);
    await advanced
      .locator('section[id^="reporting-"]')
      .filter({ hasText: new RegExp(reportType.replaceAll("_", " "), "i") })
      .getByRole("link", { name: "Record submission", exact: true })
      .click();
  }
  await expect(form).toBeVisible();
  await form.getByLabel("Submission date").fill(date);
  await form
    .getByRole("button", {
      name:
        reportType === "PORTAL_SAMPLE_DATE"
          ? "Record NYC portal submission"
          : "Record submission",
    })
    .click();
  await expect(page).toHaveURL(/\bevent=/, { timeout: 60_000 });
  await expect(
    page.locator(`form:has(input[name="reportType"][value="${reportType}"])`),
  ).toHaveCount(0);
}

async function expandObligation(section: Locator, title: string) {
  const card = section.locator("article").filter({ hasText: title }).first();
  await card
    .getByText("Required action, source record, and rule details", {
      exact: true,
    })
    .click();
}

async function recordSampleAndPortal(
  page: Page,
  sampleDate: string,
  submissionDate: string,
) {
  await recordEvent(
    page,
    "Sample",
    sampleDate,
    "ELAP culture sample with signed chain of custody",
  );
  const followUp = page.getByRole("heading", {
    name: "Submit this sample date to the NYC Health Department portal",
  });
  await expect(followUp).toBeVisible();
  await followUp
    .locator("..")
    .getByRole("link", { name: "Record NYC portal submission" })
    .click();
  await submitReport(page, "PORTAL_SAMPLE_DATE", submissionDate);
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test("customer-managed sampling is excluded from TowerTrack work", async ({
  page,
}) => {
  const name = `Owner-Managed Tower ${Date.now()}`;
  await createNycTower(page, name, "CUSTOMER");

  await page.getByRole("button", { name: "Record completed work" }).click();
  const drawer = page.getByRole("dialog", { name: "Record completed work" });
  await expect(drawer.getByRole("button", { name: "Sample" })).toHaveCount(0);
  await drawer.getByText("Less common completed work", { exact: true }).click();
  await expect(
    drawer.getByRole("button", {
      name: "Confirm owner-managed bacteriological sample",
    }),
  ).toHaveCount(0);
  await expect(
    drawer.getByText("Record External Legionella Information"),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await expect(
    page.getByRole("link", { name: /Record .*sample/i }),
  ).toHaveCount(0);
  await page.goto(`/deadlines?q=${encodeURIComponent(name)}`);
  const deadlines = page.getByRole("region", { name: "Deadlines" });
  await expect(
    deadlines.getByRole("link", { name: /annual cleaning/i }),
  ).toBeVisible();
  await expect(deadlines.getByRole("link", { name: /sample/i })).toHaveCount(0);
});

test("new NYC tower completes an auditable lifecycle and one sample closes overlapping obligations", async ({
  page,
}) => {
  const name = `Lifecycle Building ${Date.now()}`;
  const systemUrl = await createNycTower(page, name);
  await page.getByRole("button", { name: "Record completed work" }).click();
  await expect(
    page.getByRole("button", { name: "Laboratory result" }),
  ).toBeDisabled();
  await expect(
    page.getByText(/Add a Legionella sample before adding a laboratory result/),
  ).toBeVisible();

  await recordEvent(
    page,
    "Cleaning",
    "2026-06-24",
    "Initial cleaning and disinfection before first operation",
    async (form) => {
      await form.getByLabel("Startup cleaning and disinfection").check();
    },
  );
  await expect(page.getByText("Baseline required").first()).toBeVisible();
  await expect(
    page.getByText(
      "No sample requirement created by a compliance record is open.",
    ),
  ).toBeVisible();

  await recordEvent(
    page,
    "Record startup",
    "2026-06-25",
    "Commissioning startup after documented cleaning",
  );
  const samples = page
    .locator("section:visible")
    .filter({
      has: page.getByRole("heading", {
        name: "Open Legionella sampling requirements",
      }),
    })
    .last();
  await expect(samples.getByText("Startup sample").first()).toBeVisible();
  await expandObligation(samples, "Startup sample");
  await expect(samples.getByText(/Jun 28, 2026/).first()).toBeVisible();
  await expect(samples.getByText(/Jul 9, 2026/).first()).toBeVisible();
  await submitReport(page, "STARTUP_DOH_NOTIFICATION", "2026-06-26");

  await recordSampleAndPortal(page, "2026-06-29", "2026-06-30");
  await expect(samples.getByText("Startup sample")).toHaveCount(0);
  await expect(
    samples.getByText("Monthly Legionella sample").first(),
  ).toBeVisible();
  await expandObligation(samples, "Monthly Legionella sample");
  await expect(samples.getByText(/Jul 30, 2026/).first()).toBeVisible();
  await page.getByRole("button", { name: "Record completed work" }).click();
  await expect(
    page.getByRole("button", { name: "Laboratory result" }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  const recordedSample = page
    .locator("#regulatory-events article")
    .filter({ hasText: "Routine legionella sample collected" })
    .first();
  await recordedSample.getByRole("link", { name: "Record lab result" }).click();
  await expect(page).toHaveURL(/record=result.*sample=/);
  await expect(
    page.locator("#record-event").getByRole("heading", {
      name: "Record Legionella result received",
    }),
  ).toBeVisible();
  await expect(
    page.locator('#record-event input[name="sampleEventId"]'),
  ).toHaveValue(/.+/);
  await page.getByRole("button", { name: "Close event recorder" }).click();
  await expect(page).toHaveURL(/\?view=history(?:#|$)/);
  await recordEvent(
    page,
    "Inspection",
    "2026-06-29",
    "Qualified-person commissioning inspection",
  );
  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await expect(
    page.locator('time[datetime="2026-09-27"]:visible').first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "Record completed work" }).click();
  await page
    .locator("#record-event")
    .getByText("Less common completed work", { exact: true })
    .click();
  await page.getByRole("button", { name: "Disinfection" }).click();
  const recorder = page.locator("#record-event");
  await recorder.getByLabel(/date.*Required/).fill("2026-06-29");
  await saveRecorder(page, async (form) => {
    await form
      .getByLabel("Notes")
      .fill("Preventive disinfection with field treatment record");
    await form.getByText(/^Save impact —/).click();
    await form
      .getByText("View detailed compliance changes", { exact: true })
      .click();
    await expect(
      form.getByText(/weekend dates inside this window/),
    ).toBeVisible();
  });
  await expandObligation(samples, "Post disinfection retest");
  await expect(samples.getByText(/Jul 2, 2026/).first()).toBeVisible();

  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  await page
    .locator("#regulatory-events article")
    .filter({ hasText: "High legionella disinfection" })
    .filter({ hasText: "Jun 29, 2026" })
    .getByRole("link", { name: /View or edit event/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", {
      name: "The information is wrong—replace it with corrected information",
    }),
  ).toBeVisible();
  await page.getByLabel(/date.*Required/).fill("2026-06-28");
  await expect(page.getByLabel(/date.*Required/)).toHaveValue("2026-06-28");
  await page
    .getByLabel("Correction reason (required)")
    .fill("Corrected against the signed treatment ticket");
  await page.getByRole("button", { name: "Save corrected record" }).click();
  await expect(page.getByText(/Compliance record corrected/)).toBeVisible();
  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await openAdvancedRequirements(page);
  await expect(samples.getByText("Post disinfection retest")).toHaveCount(1);
  await expect(
    page.locator('time[datetime="2026-07-05"]:visible').first(),
  ).toBeVisible();

  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  await page
    .locator("#regulatory-events article")
    .filter({ hasText: "High legionella disinfection" })
    .filter({ hasText: "Jun 28, 2026" })
    .getByRole("link", { name: /View or edit event/ })
    .first()
    .click();
  await page
    .getByLabel("Reason this record is invalid · Required")
    .fill("Treatment was recorded against the wrong cooling tower");
  await page.getByLabel(/I understand this marks the record invalid/).check();
  await page.getByRole("button", { name: "Mark record invalid" }).click();
  await expect(
    page.getByText(/Compliance record marked invalid/),
  ).toBeVisible();
  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await openAdvancedRequirements(page);
  await expect(samples.getByText("Post disinfection retest")).toHaveCount(0);

  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  await page
    .locator("#regulatory-events article")
    .filter({ hasText: "Routine legionella sample collected" })
    .first()
    .getByRole("link", { name: "Record lab result" })
    .click();
  await saveRecorder(page, async (form) => {
    await form.getByLabel(/date.*Required/).fill("2026-07-08");
    await form
      .getByLabel("Notes")
      .fill("Final ELAP report reviewed by the qualified person");
    await expect(form.locator('input[name="sampleEventId"]')).toHaveValue(/.+/);
    await expect(form.getByText(/Collected Monday 06\/29\/2026/)).toBeVisible();
    await form.getByLabel("Detected", { exact: true }).click();
    await form.getByLabel("Result (CFU/mL)").fill("250");
  });
  await page.getByRole("link", { name: "Work to do", exact: true }).click();
  await openAdvancedRequirements(page);
  await expect(
    page.getByRole("heading", { name: "Level 3 corrective action" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Legionella level 3 retest" }).first(),
  ).toBeVisible();

  await recordEvent(
    page,
    "Disinfection",
    "2026-07-09",
    "Corrective biocide response to the Level 3 result",
  );
  await expect(
    page
      .getByRole("heading", { name: "All required work", exact: true })
      .locator("..")
      .getByRole("heading", { name: "Level 3 corrective action" }),
  ).toHaveCount(0);
  const completedAction = page.locator('section[id^="reporting-"]').filter({
    has: page.getByRole("heading", {
      name: "Level 3 corrective action",
      exact: true,
    }),
  });
  await expect(
    completedAction.getByText("Completed on time", { exact: true }),
  ).toBeVisible();
  await expect(
    samples.getByText("Post disinfection retest").first(),
  ).toBeVisible();

  await page.goto("/work/compatible-work");
  const opportunity = page.locator("article").filter({ hasText: name });
  await expect(
    opportunity.getByText(
      /Completed work on one valid date can satisfy [2-9] requirements/,
    ),
  ).toBeVisible();
  await expect(opportunity.getByText("Schedule this visit")).toHaveCount(0);
  await opportunity
    .getByRole("link", { name: /Open tower:/ })
    .last()
    .click();
  await expect(page).toHaveURL(/\/systems\/[a-z0-9]+#record-event$/);
  await expect(
    page.getByRole("heading", { name: "What happened?" }),
  ).toBeVisible();
  await recordEvent(
    page,
    "Sample",
    "2026-07-12",
    "Technician collected one sample covering every compatible open window",
  );
  await expect(samples.getByText("Post disinfection retest")).toHaveCount(0);
  await expect(
    page.locator('time[datetime="2026-08-12"]:visible').first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Submit this sample date to the NYC Health Department portal",
    }),
  ).toBeVisible();
});

test("a year-round tower keeps one rolling sample clock and closes historical portal follow-ups", async ({
  page,
}) => {
  const name = `Year-Round Tower ${Date.now()}`;
  await createNycTower(page, name);
  const systemUrl = page.url().split("?")[0];
  await recordEvent(
    page,
    "Cleaning",
    "2026-05-08",
    "Startup cleaning before continuous year-round operation",
    async (form) => {
      await form.getByLabel("Startup cleaning and disinfection").check();
    },
  );
  await recordEvent(
    page,
    "Record startup",
    "2026-05-09",
    "Start of continuous operation",
  );
  await submitReport(page, "STARTUP_DOH_NOTIFICATION", "2026-05-10");

  for (const [sample, submitted] of [
    ["2026-05-12", "2026-05-13"],
    ["2026-06-08", "2026-06-09"],
    ["2026-07-09", "2026-07-10"],
  ] as const) {
    await recordSampleAndPortal(page, sample, submitted);
  }

  const samples = page
    .locator("section:visible")
    .filter({
      has: page.getByRole("heading", {
        name: "Open Legionella sampling requirements",
      }),
    })
    .last();
  await expect(
    samples.getByRole("heading", {
      name: "Monthly Legionella sample",
      exact: true,
    }),
  ).toHaveCount(1);
  await expect(
    samples.locator('time[datetime="2026-08-09"]:visible'),
  ).toBeVisible();
  const portalHistory = page.locator('section[id^="reporting-"]').filter({
    has: page.getByRole("heading", {
      name: "NYC portal follow-up",
      exact: true,
    }),
  });
  await expect(portalHistory).toHaveCount(3);
  await expect(
    portalHistory.getByText(/^Completed on time · Submitted/),
  ).toHaveCount(3);
  await expect(
    portalHistory.getByRole("link", { name: "Record NYC portal submission" }),
  ).toHaveCount(0);
  await expect(page.getByText("Overdue requirement")).toHaveCount(0);

  await page.goto(systemUrl);
  await recordEvent(
    page,
    "Cleaning",
    "2026-07-12",
    "Completed the required physical cleaning",
  );
  await expect(page.getByText("Compliance updated")).toBeVisible();
});

test("a seasonal tower preserves its history but stops the routine clock after shutdown", async ({
  page,
}) => {
  const name = `Seasonal Tower ${Date.now()}`;
  await createNycTower(page, name);
  await page
    .getByLabel("Tower workspace")
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  const seasonalForm = page.locator("form").filter({
    has: page.getByRole("button", { name: "Save operating schedule" }),
  });
  await seasonalForm.getByRole("radio", { name: /^Seasonal/ }).check();
  await seasonalForm.getByLabel("Season start month").selectOption("5");
  await seasonalForm.getByLabel("Season start day").fill("1");
  await seasonalForm.getByLabel("Season end month").selectOption("6");
  await seasonalForm.getByLabel("Season end day").fill("30");
  await seasonalForm
    .getByLabel("Reason for change")
    .fill("Document May through June seasonal operation");
  await seasonalForm
    .getByRole("button", { name: "Save operating schedule" })
    .click();
  await expect(
    page.getByText("Seasonal Tower · May 1–Jun 30").first(),
  ).toBeVisible();

  await recordEvent(
    page,
    "Cleaning",
    "2026-05-08",
    "Pre-startup seasonal cleaning and disinfection",
    async (form) => {
      await form.getByLabel("Startup cleaning and disinfection").check();
    },
  );
  await recordEvent(page, "Record startup", "2026-05-09", "Seasonal startup");
  await submitReport(page, "STARTUP_DOH_NOTIFICATION", "2026-05-10");
  for (const [sample, submitted] of [
    ["2026-05-12", "2026-05-13"],
    ["2026-06-08", "2026-06-09"],
  ] as const) {
    await recordSampleAndPortal(page, sample, submitted);
  }
  await recordEvent(
    page,
    "Record shutdown",
    "2026-06-30",
    "Tower fully drained for the end of its operating season",
  );
  await submitReport(page, "SHUTDOWN_DOH_NOTIFICATION", "2026-07-01");

  const samples = page
    .locator("section:visible")
    .filter({
      has: page.getByRole("heading", {
        name: "Open Legionella sampling requirements",
      }),
    })
    .last();
  await expect(samples.getByText("Monthly Legionella sample")).toHaveCount(0);
  await expect(page.getByText("Inactive").first()).toBeVisible();
  await page.getByRole("link", { name: "Tower records", exact: true }).click();
  await expect(
    page
      .locator("#regulatory-events")
      .getByText("Routine legionella sample collected"),
  ).toHaveCount(2);
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByText("More tower information", { exact: true }).click();
  await expect(page.getByText("No open summertime requirement")).toBeVisible();
});
