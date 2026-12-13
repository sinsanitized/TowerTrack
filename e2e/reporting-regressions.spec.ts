import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { asUtc, dateOnly } from "@/lib/date";
import { rebuildSystemComplianceProjections } from "@/lib/obligation-projections";

const databaseUrl = process.env.E2E_DATABASE_URL;
if (!databaseUrl)
  throw new Error("E2E_DATABASE_URL is required for reporting regressions.");
const db = new PrismaClient({ datasourceUrl: databaseUrl });
let systemId: string;
let portalObligationId: string;
let routineObligationId: string;
let routineDeadline: string;

test.beforeAll(async () => {
  const admin = await db.user.findUniqueOrThrow({
    where: {
      email: process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local",
    },
  });
  const shared = await db.ruleProfile.findUniqueOrThrow({
    where: { id: "nyc-2026" },
  });
  const suffix = randomUUID().slice(0, 8);
  const customer = await db.customer.create({
    data: {
      organizationId: admin.organizationId,
      name: `Late reporting test ${suffix}`,
      accountNumber: `REPORT-${suffix}`,
    },
  });
  const building = await db.building.create({
    data: {
      customerId: customer.id,
      buildingName: `Reporting Building ${suffix}`,
      streetAddress: "10 Portal Test Way",
      city: "New York",
      state: "NY",
      postalCode: "10001",
      routeZone: "TEST",
    },
  });
  const system = await db.coolingTowerSystem.create({
    data: {
      buildingId: building.id,
      jurisdictionId: shared.jurisdictionId!,
      ruleProfileId: shared.id,
      ruleConfiguration: "NYC_AND_NYS",
      ruleConfigurationEffectiveDate: asUtc("2026-01-01"),
      internalJobNumber: `REPORT-${suffix}`,
      systemName: "CT-Portal",
      legionellaResponsibility: "OUR_COMPANY",
      laboratoryResultResponsibility: "OUR_COMPANY",
      operatingStatus: "OPERATING",
      operationPeriodType: "YEAR_ROUND",
    },
  });
  systemId = system.id;
  await db.towerRuleAssignment.create({
    data: {
      coolingTowerSystemId: system.id,
      configuration: "NYC_AND_NYS",
      ruleProfileId: shared.id,
      effectiveStartDate: asUtc("2026-01-01"),
      changedById: admin.id,
      reason: "Reporting regression test assignment",
    },
  });
  const sample = await db.serviceEvent.create({
    data: {
      coolingTowerSystemId: system.id,
      eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
      eventDate: asUtc("2026-06-01"),
      recordedById: admin.id,
      details: { performedByResponsibility: "OUR_COMPANY" },
    },
  });
  await db.$transaction((tx) =>
    rebuildSystemComplianceProjections(tx, system.id, "2026-07-13"),
  );
  const portal = await db.reportingObligation.findFirstOrThrow({
    where: {
      coolingTowerSystemId: system.id,
      obligationType: "PORTAL_SAMPLE_DATE",
      triggerEventId: sample.id,
    },
  });
  const routine = await db.sampleObligation.findFirstOrThrow({
    where: {
      coolingTowerSystemId: system.id,
      obligationType: "ROUTINE_OPERATING_SAMPLE",
      triggerEventId: sample.id,
    },
  });
  portalObligationId = portal.id;
  routineObligationId = routine.id;
  routineDeadline = dateOnly(routine.latestDueDate!);
});

test.afterAll(async () => {
  await db.$disconnect();
});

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

test("records, corrects, and voids a late NYC portal submission", async ({
  page,
}) => {
  await page.goto(
    `/systems/${systemId}?view=obligations&report=${portalObligationId}`,
  );
  await page.getByLabel("Actual submission date · Required").fill("2026-06-10");
  await page
    .getByRole("button", { name: "Record NYC portal submission" })
    .click();
  await expect(page.getByText(/^Completed late/)).toBeVisible();

  const firstSubmission = await db.serviceEvent.findFirstOrThrow({
    where: {
      coolingTowerSystemId: systemId,
      eventType: "REPORT_SUBMITTED",
      status: "ACTIVE",
    },
  });
  expect(
    await db.reportingObligation.findUniqueOrThrow({
      where: { id: portalObligationId },
    }),
  ).toMatchObject({
    status: "COMPLETED",
    completedByEventId: firstSubmission.id,
  });
  expect(
    dateOnly(
      (
        await db.sampleObligation.findUniqueOrThrow({
          where: { id: routineObligationId },
        })
      ).latestDueDate!,
    ),
  ).toBe(routineDeadline);

  await page.goto(
    `/systems/${systemId}/events/${firstSubmission.id}?returnTo=%2Fhistory%3Fpage%3D2`,
  );
  const correction = page
    .locator("summary")
    .filter({ hasText: "Correct this record" });
  await expect(correction).toBeVisible();
  await correction.click();
  await expect(
    page.getByLabel("Reason this record is invalid · Required"),
  ).toBeHidden();
  await page.getByLabel("Work completion date · Required").fill("2026-06-11");
  await page
    .getByLabel("Correction reason (required)")
    .fill("Corrected from the portal confirmation record");
  const saveCorrection = page.getByRole("button", {
    name: "Save corrected record",
  });
  const previewPosition = await page
    .getByRole("heading", { name: "Before saving" })
    .boundingBox();
  const savePosition = await saveCorrection.boundingBox();
  expect(previewPosition!.y).toBeLessThan(savePosition!.y);
  await saveCorrection.click();
  await expect(page).toHaveURL(/\/history\?page=2&workflowNotice=/);
  await expect(
    page.getByRole("status").filter({ hasText: "Record corrected." }),
  ).toBeVisible();
  const replacement = await db.serviceEvent.findFirstOrThrow({
    where: { correctedFromEventId: firstSubmission.id },
  });
  expect(
    (
      await db.reportingObligation.findUniqueOrThrow({
        where: { id: portalObligationId },
      })
    ).completedByEventId,
  ).toBe(replacement.id);

  await page.goto(`/systems/${systemId}/events/${replacement.id}?edit=1`);
  await page.getByText("Mark this record invalid", { exact: true }).click();
  await page
    .getByLabel("Reason this record is invalid · Required")
    .fill("Portal confirmation was withdrawn as entered in error");
  await page.getByLabel(/I understand this marks the record invalid/).check();
  await page.getByRole("button", { name: "Mark record invalid" }).click();
  await expect(page).toHaveURL(/voidedEvent=1/);
  expect(
    await db.reportingObligation.findUniqueOrThrow({
      where: { id: portalObligationId },
    }),
  ).toMatchObject({ status: "MISSED", completedByEventId: null });
  expect(
    dateOnly(
      (
        await db.sampleObligation.findUniqueOrThrow({
          where: { id: routineObligationId },
        })
      ).latestDueDate!,
    ),
  ).toBe(routineDeadline);
});

test("lab results require a sample choice unless opened from a sample", async ({
  page,
}) => {
  const recordedById = (
    await db.serviceEvent.findFirstOrThrow({
      where: { coolingTowerSystemId: systemId },
      select: { recordedById: true },
    })
  ).recordedById;
  const second = await db.serviceEvent.create({
    data: {
      coolingTowerSystemId: systemId,
      eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
      eventDate: asUtc("2026-07-03"),
      recordedById,
      notes: "Collected at the east basin",
    },
  });
  await page.goto(`/systems/${systemId}?record=result`);
  const recorder = page.locator("#record-event");
  const sample = recorder.getByLabel(/Sample tested/);
  const receivedDate = recorder.getByLabel(
    "Date you received the lab result · Required",
  );
  await expect(sample).toBeFocused();
  await expect(
    recorder.getByText(/The collection date is shown above/),
  ).toBeVisible();
  const sampleBox = await sample.boundingBox();
  const dateBox = await receivedDate.boundingBox();
  expect(sampleBox!.y).toBeLessThan(dateBox!.y);
  await expect(sample).toHaveValue("");
  await sample.selectOption(second.id);
  await expect(
    recorder.getByText("Collected at the east basin", { exact: true }),
  ).toBeVisible();

  await page.goto(`/systems/${systemId}?record=result&sample=${second.id}`);
  await expect(recorder.locator('input[name="sampleEventId"]')).toHaveValue(
    second.id,
  );
  await expect(
    recorder.getByText("Collected at the east basin", { exact: true }),
  ).toBeVisible();
  const queue = "/samples?status=RESULTS_NEEDED&q=ct-portal";
  await page.goto(queue);
  const entry = page
    .getByRole("link", { name: "Enter laboratory result for CT-Portal" })
    .and(page.locator(`a[href*="sample=${second.id}"]`));
  await entry.click();
  await recorder
    .getByRole("button", { name: "Back to Sample results", exact: true })
    .click();
  await expect(page).toHaveURL(queue);
  await entry.click();
  await receivedDate.fill("2026-07-10");
  await recorder.getByLabel("None detected", { exact: true }).click();
  await recorder
    .getByRole("button", { name: "Save result and continue" })
    .click();
  await expect(page).toHaveURL(
    /status=RESULTS_NEEDED&q=ct-portal&workflowNotice=/,
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Compliance record saved" }),
  ).toBeVisible();
  const saved = await db.labResult.findUniqueOrThrow({
    where: { sampleEventId: second.id },
  });
  expect(dateOnly(saved.receivedDate)).toBe("2026-07-10");
});
