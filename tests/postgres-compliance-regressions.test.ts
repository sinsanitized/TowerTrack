import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { addDays, asUtc, dateOnly } from "@/lib/date";
import { db as integrationClient } from "@/lib/db";
import { createAssignedRuleProfileVersion } from "@/lib/rule-profile-version";
import { compareProjectionOnRestore } from "@/lib/projection-reconciliation";
import { complianceDashboardRows, planningRows } from "@/lib/queries";
import { recordServiceEvent } from "@/lib/service-event-recording";
import { parseServiceEventCommand } from "@/lib/service-event-command";
import {
  correctServiceEvent,
  voidServiceEvent,
} from "@/lib/service-event-history";
import {
  lockSystemCompliance,
  rebuildSystemComplianceProjections,
} from "@/lib/obligation-projections";

const databaseUrl = process.env.E2E_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const datasourceUrl = process.env.E2E_DATABASE_URL;
  return { db: datasourceUrl ? new PrismaClient({ datasourceUrl }) : null };
});
const db = databaseUrl ? integrationClient : null;

async function createTower(input: {
  label: string;
  profileId: string;
  configuration: "NYC_AND_NYS" | "NYS_ONLY";
}) {
  const client = db!;
  const suffix = `${input.label}-${randomUUID().slice(0, 8)}`;
  const profile = await client.ruleProfile.findUniqueOrThrow({
    where: { id: input.profileId },
    select: { jurisdictionId: true },
  });
  const jurisdictionId = profile.jurisdictionId!;
  const organization = await client.organization.create({
    data: { name: `Regression ${suffix}` },
  });
  const user = await client.user.create({
    data: {
      organizationId: organization.id,
      name: "Regression Administrator",
      email: `${suffix}@example.test`,
      passwordHash: "not-used-by-integration-tests",
      role: "ADMIN",
    },
  });
  const customer = await client.customer.create({
    data: {
      organizationId: organization.id,
      name: `Customer ${suffix}`,
      accountNumber: `ACCT-${suffix}`,
    },
  });
  const building = await client.building.create({
    data: {
      customerId: customer.id,
      buildingName: `Building ${suffix}`,
      streetAddress: "1 Test Way",
      city: "New York",
      state: "NY",
      postalCode: "10001",
      routeZone: "TEST",
    },
  });
  const system = await client.coolingTowerSystem.create({
    data: {
      buildingId: building.id,
      jurisdictionId,
      ruleProfileId: input.profileId,
      ruleConfiguration: input.configuration,
      ruleConfigurationEffectiveDate: asUtc("2026-01-01"),
      internalJobNumber: `JOB-${suffix}`,
      systemName: "CT-1",
      operatingStatus: "OPERATING",
      operationPeriodType: "YEAR_ROUND",
    },
  });
  await client.towerRuleAssignment.create({
    data: {
      coolingTowerSystemId: system.id,
      configuration: input.configuration,
      ruleProfileId: input.profileId,
      effectiveStartDate: asUtc("2026-01-01"),
      changedById: user.id,
      reason: "PostgreSQL regression test baseline assignment",
    },
  });
  return { organization, user, system };
}

async function recordSample(systemId: string, userId: string, date: string) {
  return db!.serviceEvent.create({
    data: {
      coolingTowerSystemId: systemId,
      eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
      eventDate: asUtc(date),
      recordedById: userId,
      details: { performedByResponsibility: "OUR_COMPANY" },
    },
  });
}

integration.sequential("PostgreSQL compliance regressions", () => {
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("uses historical active samples and current-year maintenance on the dashboard", async () => {
    const { organization, system, user } = await createTower({
      label: "dashboard-event-history",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const sample = await recordSample(system.id, user.id, "2025-12-31");
    await db!.serviceEvent.createMany({
      data: (
        [
          ["CLEANING_COMPLETED", "2025-12-31"],
          ["CLEANING_COMPLETED", "2026-01-01"],
          ["CLEANING_COMPLETED", "2027-01-01"],
          ["SUMMERTIME_HYPERHALOGENATION", "2026-07-13"],
        ] as const
      ).map(([eventType, date]) => ({
        eventType,
        coolingTowerSystemId: system.id,
        recordedById: user.id,
        eventDate: asUtc(date),
      })),
    });
    const scope = { organizationId: organization.id, today: "2026-07-14" };
    const [row] = await complianceDashboardRows(scope);
    expect(row.complianceHealth.label).not.toBe("Baseline required");
    expect(row.cleaning).toMatchObject({
      completed: 1,
      lastCompletedDate: "2026-01-01",
    });
    expect(row.summertimeHyperhalogenation.completedDate).toBe("2026-07-13");

    await db!.serviceEvent.update({
      where: { id: sample.id },
      data: { status: "VOIDED" },
    });
    const [afterVoid] = await complianceDashboardRows(scope);
    expect(afterVoid.complianceHealth.label).toBe("Baseline required");
  });

  it("keeps scheduled sample families separate across rebuilds", async () => {
    const { system, user } = await createTower({
      label: "scheduled-sample-families",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const date = asUtc("2026-07-12");
    const visit = await db!.visit.create({
      data: {
        buildingId: system.buildingId,
        scheduledDate: date,
        createdById: user.id,
      },
    });
    const activities = await Promise.all(
      (
        ["ROUTINE_LEGIONELLA_SAMPLE", "ROUTINE_BACTERIOLOGICAL_SAMPLE"] as const
      ).map((activityType) =>
        db!.visitActivity.create({
          data: {
            visitId: visit.id,
            coolingTowerSystemId: system.id,
            activityType,
            scheduledDate: date,
            ruleProfileId: system.ruleProfileId,
            sourceAuthority: "REGULATORY",
          },
        }),
      ),
    );
    const legionella = await recordSample(system.id, user.id, "2026-07-08");
    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: system.id,
        recordedById: user.id,
        eventType: "BACTERIOLOGICAL_SAMPLE_COLLECTED",
        eventDate: asUtc("2026-07-08"),
      },
    });
    const rebuild = () =>
      db!.$transaction((tx) =>
        rebuildSystemComplianceProjections(tx, system.id, "2026-07-12"),
      );
    const state = () =>
      db!.sampleObligation.findMany({
        where: { coolingTowerSystemId: system.id },
        select: { id: true, obligationType: true, status: true },
        orderBy: { id: "asc" },
      });
    await rebuild();
    const initial = await state();
    for (const [index, type] of [
      "ROUTINE_OPERATING_SAMPLE",
      "ROUTINE_BACTERIOLOGICAL_SAMPLE",
    ].entries()) {
      const obligation = initial.find((item) => item.obligationType === type);
      expect(obligation?.status).toBe("SCHEDULED");
      const activity = await db!.visitActivity.findUniqueOrThrow({
        where: { id: activities[index].id },
      });
      expect(activity.details).toMatchObject({
        obligationIds: [obligation?.id],
        schedulingWarning: null,
      });
    }
    await rebuild();
    expect(await state()).toEqual(initial);
    await db!.serviceEvent.update({
      where: { id: legionella.id },
      data: { status: "VOIDED" },
    });
    await rebuild();
    const unlinked = await db!.visitActivity.findUniqueOrThrow({
      where: { id: activities[0].id },
    });
    expect(unlinked.details).toMatchObject({
      obligationIds: [],
      schedulingWarning: expect.any(String),
    });
  });

  it("keeps unverified sampling evidence out of planning and dashboard status", async () => {
    const { system, user, organization } = await createTower({
      label: "unverified-baseline",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    const scope = {
      organizationId: organization.id,
      systemId: system.id,
      today: "2026-07-13",
    };
    const writeSample = (details?: Prisma.InputJsonObject) =>
      db!.serviceEvent.create({
        data: {
          coolingTowerSystemId: system.id,
          recordedById: user.id,
          eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
          eventDate: asUtc("2026-07-13"),
          details,
        },
      });
    await writeSample({
      source: "LEGACY_EXCEL",
      verificationStatus: "UNVERIFIED",
    });
    const [missing] = await complianceDashboardRows(scope);
    expect(missing.complianceHealth.label).toBe("Baseline required");
    const [plan] = await planningRows(scope);
    expect(plan.lastSample).toBeNull();
    expect(plan.status.label).toBe("Baseline required");

    await writeSample();
    const [current] = await complianceDashboardRows(scope);
    expect(current.complianceHealth.label).not.toBe("Baseline required");
    expect((await planningRows(scope))[0].lastSample).toBe("2026-07-13");
    await db!.serviceEvent.createMany({
      data: [
        {
          eventType: "CLEANING_COMPLETED" as const,
          eventDate: asUtc("2026-07-10"),
        },
        {
          eventType: "STARTUP_CLEANING_DISINFECTION" as const,
          eventDate: asUtc("2026-07-11"),
        },
        {
          eventType: "FULL_REMEDIATION" as const,
          eventDate: asUtc("2026-07-13"),
          details: { source: "LEGACY_EXCEL", verificationStatus: "UNVERIFIED" },
        },
      ].map((event) => ({
        ...event,
        coolingTowerSystemId: system.id,
        recordedById: user.id,
      })),
    });
    expect((await planningRows(scope))[0].lastCleaning).toBe("2026-07-11");
  });

  it("versions an organization profile and preserves the rule used before its effective date", async () => {
    const { system, user, organization } = await createTower({
      label: "historical-profile-version",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    const shared = await db!.ruleProfile.findUniqueOrThrow({
      where: { id: "nys-only" },
      include: { rules: true },
    });
    const copied = await db!.ruleProfile.create({
      data: {
        id: randomUUID(),
        name: "Synthetic NYS revision",
        organizationId: organization.id,
        jurisdictionMode: shared.jurisdictionMode,
        jurisdictionId: shared.jurisdictionId,
        effectiveStartDate: asUtc("2026-01-01"),
        description: "Version regression fixture",
        legionellaIntervalDays: shared.legionellaIntervalDays,
        rules: {
          create: shared.rules.map(
            ({ id, ruleProfileId, createdAt, updatedAt, ...fields }) => {
              void id;
              void ruleProfileId;
              void createdAt;
              void updatedAt;
              return { ...fields, id: randomUUID() };
            },
          ),
        },
      },
      include: { rules: true },
    });
    await db!.$transaction([
      db!.coolingTowerSystem.update({
        where: { id: system.id },
        data: { ruleProfileId: copied.id },
      }),
      db!.towerRuleAssignment.updateMany({
        where: { coolingTowerSystemId: system.id, effectiveEndDate: null },
        data: { ruleProfileId: copied.id },
      }),
    ]);
    const writeSample = (day: string) =>
      db!.serviceEvent.create({
        data: {
          coolingTowerSystemId: system.id,
          recordedById: user.id,
          eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
          eventDate: asUtc(day),
        },
      });
    const routine = (triggerEventId: string) =>
      db!.sampleObligation.findFirstOrThrow({
        where: {
          coolingTowerSystemId: system.id,
          triggerEventId,
          obligationType: "ROUTINE_OPERATING_SAMPLE",
        },
      });
    const first = await writeSample("2026-06-28");
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, "2026-07-12"),
    );
    const before = await routine(first.id);
    const oldRule = copied.rules.find(
      (rule) => rule.requirementType === "ROUTINE_LEGIONELLA_SAMPLE",
    )!;
    const version = await db!.$transaction((tx) =>
      createAssignedRuleProfileVersion(
        tx,
        {
          id: copied.id,
          systems: [{ id: system.id }],
        },
        {
          organizationId: organization.id,
          actorId: user.id,
          effectiveDate: "2026-07-13",
          reason: "Synthetic prospective rule revision",
          timing: { legionellaIntervalDays: 45 },
          ruleUpdate: {
            id: oldRule.id,
            data: { frequencyDays: 45, revision: oldRule.revision + 1 },
          },
        },
      ),
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, "2026-07-13"),
    );
    expect(await routine(first.id)).toMatchObject({
      latestDueDate: before.latestDueDate,
      ruleSetVersion: before.ruleSetVersion,
    });
    const second = await writeSample("2026-07-14");
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, "2026-07-14"),
    );
    const after = await routine(second.id);
    expect(dateOnly(after.latestDueDate!)).toBe(addDays("2026-07-14", 45));
    expect(after.ruleSetVersion).toContain(version.profileId);
    expect(
      await db!.ruleDefinition.findUniqueOrThrow({ where: { id: oldRule.id } }),
    ).toMatchObject({
      frequencyDays: oldRule.frequencyDays,
      revision: oldRule.revision,
    });
  });

  it("reports projection drift and rolls back its comparison replay", async () => {
    const { system, user } = await createTower({
      label: "projection-comparison",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    const today = "2026-07-13";
    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: system.id,
        recordedById: user.id,
        eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        eventDate: asUtc(today),
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, today),
    );
    expect(await compareProjectionOnRestore(db!, system.id, today)).toEqual([]);
    const sample = await db!.sampleObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: system.id,
        obligationType: "ROUTINE_OPERATING_SAMPLE",
      },
    });
    const stale = asUtc("2026-07-30");
    await db!.sampleObligation.update({
      where: { id: sample.id },
      data: { latestDueDate: stale },
    });
    expect(await compareProjectionOnRestore(db!, system.id, today)).toContain(
      "samples",
    );
    const after = await db!.sampleObligation.findUniqueOrThrow({
      where: { id: sample.id },
    });
    expect(dateOnly(after.latestDueDate!)).toBe(dateOnly(stale));
  });

  it("ignores unverified imports and rolls back an interrupted rebuild", async () => {
    const { system, user } = await createTower({
      label: "import-rollback",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: system.id,
        recordedById: user.id,
        eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        eventDate: asUtc("2026-07-01"),
        details: { source: "LEGACY_EXCEL", verificationStatus: "UNVERIFIED" },
      },
    });
    const where = { coolingTowerSystemId: system.id };
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, "2026-07-12"),
    );
    expect(await db!.sampleObligation.count({ where })).toBe(0);
    await expect(
      db!.$transaction(async (tx) => {
        await lockSystemCompliance(tx, system.id);
        await tx.serviceEvent.create({
          data: {
            ...where,
            recordedById: user.id,
            eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
            eventDate: asUtc("2026-07-08"),
          },
        });
        await rebuildSystemComplianceProjections(tx, system.id, "2026-07-12");
        expect(await tx.sampleObligation.count({ where })).toBeGreaterThan(0);
        throw new Error("interrupt test transaction");
      }),
    ).rejects.toThrow("interrupt test transaction");
    expect(await db!.serviceEvent.count({ where })).toBe(1);
    expect(await db!.sampleObligation.count({ where })).toBe(0);
  });

  it("preserves pre-shutdown misses and closes later routine deadlines", async () => {
    const { system, user } = await createTower({
      label: "shutdown-replay",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const first = await recordSample(system.id, user.id, "2026-05-12");
    const second = await recordSample(system.id, user.id, "2026-06-20");
    const rebuild = () =>
      db!.$transaction((tx) =>
        rebuildSystemComplianceProjections(tx, system.id, "2026-07-25"),
      );
    const routineStatuses = async () => {
      const rows = await db!.sampleObligation.findMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: "ROUTINE_OPERATING_SAMPLE",
        },
        select: { triggerEventId: true, status: true },
      });
      return Object.fromEntries(
        rows.map((row) => [row.triggerEventId, row.status]),
      );
    };
    await rebuild();
    expect(await routineStatuses()).toMatchObject({
      [first.id]: "MISSED",
      [second.id]: "MISSED",
    });

    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: system.id,
        eventType: "SHUTDOWN",
        eventDate: asUtc("2026-06-30"),
        recordedById: user.id,
      },
    });
    await rebuild();
    const expected = { [first.id]: "MISSED", [second.id]: "SUPERSEDED" };
    expect(await routineStatuses()).toMatchObject(expected);
    await rebuild();
    const rebuilt = await routineStatuses();
    expect(rebuilt[first.id]).toBe("MISSED");
    expect(rebuilt).not.toHaveProperty(second.id);
  });

  it("reopens a retest when its completing sample is voided", async () => {
    const { system, user } = await createTower({
      label: "voided-retest-sample",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const treatment = await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: system.id,
        eventType: "HIGH_LEGIONELLA_DISINFECTION",
        eventDate: asUtc("2026-07-08"),
        recordedById: user.id,
      },
    });
    const sample = await recordSample(system.id, user.id, "2026-07-12");
    const rebuild = () =>
      db!.$transaction((tx) =>
        rebuildSystemComplianceProjections(tx, system.id, "2026-07-13"),
      );
    const retest = () =>
      db!.sampleObligation.findFirstOrThrow({
        where: {
          coolingTowerSystemId: system.id,
          triggerEventId: treatment.id,
          obligationType: "POST_DISINFECTION_RETEST",
        },
      });
    await rebuild();
    expect(await retest()).toMatchObject({
      status: "COMPLETED",
      completedByEventId: sample.id,
    });

    await db!.serviceEvent.update({
      where: { id: sample.id },
      data: { status: "VOIDED" },
    });
    await rebuild();
    const reopened = await retest();
    expect(reopened).toMatchObject({
      status: "PENDING",
      completedByEventId: null,
    });
    expect(dateOnly(reopened.latestDueDate!)).toBe("2026-07-15");
  });

  it("reopens an inspection deadline when the completing inspection is voided", async () => {
    const { system, user } = await createTower({
      label: "voided-inspection",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const record = (day: string) =>
      db!.serviceEvent.create({
        data: {
          coolingTowerSystemId: system.id,
          eventType: "QUARTERLY_INSPECTION_COMPLETED",
          eventDate: asUtc(day),
          recordedById: user.id,
        },
      });
    const trigger = await record("2026-05-12");
    const completion = await record("2026-07-10");
    const rebuild = () =>
      db!.$transaction((tx) =>
        rebuildSystemComplianceProjections(tx, system.id, "2026-07-13"),
      );
    const obligation = () =>
      db!.inspectionObligation.findFirstOrThrow({
        where: { coolingTowerSystemId: system.id, triggerEventId: trigger.id },
      });
    await rebuild();
    expect(await obligation()).toMatchObject({
      status: "COMPLETED",
      completedByEventId: completion.id,
    });

    await db!.serviceEvent.update({
      where: { id: completion.id },
      data: { status: "VOIDED" },
    });
    await rebuild();
    const reopened = await obligation();
    expect(reopened).toMatchObject({
      status: "PENDING",
      completedByEventId: null,
    });
    expect(dateOnly(reopened.latestDueDate!)).toBe("2026-08-10");
  });

  it("isolates an explicitly assigned organization profile copy", async () => {
    const [towerA, towerB] = await Promise.all([
      createTower({
        label: "org-a",
        profileId: "nyc-2026",
        configuration: "NYC_AND_NYS",
      }),
      createTower({
        label: "org-b",
        profileId: "nyc-2026",
        configuration: "NYC_AND_NYS",
      }),
    ]);
    await Promise.all([
      recordSample(towerA.system.id, towerA.user.id, "2026-06-01"),
      recordSample(towerB.system.id, towerB.user.id, "2026-06-01"),
    ]);
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, towerA.system.id, "2026-06-05"),
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, towerB.system.id, "2026-06-05"),
    );
    const baselineB = await db!.sampleObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: towerB.system.id,
        obligationType: "ROUTINE_OPERATING_SAMPLE",
      },
    });

    const source = await db!.ruleProfile.findUniqueOrThrow({
      where: { id: "nyc-2026" },
      include: { rules: true },
    });
    const copiedId = `org-copy-${randomUUID()}`;
    await db!.$transaction(async (tx) => {
      await tx.ruleProfile.create({
        data: {
          id: copiedId,
          organizationId: towerA.organization.id,
          name: "Organization A NYC copy",
          jurisdictionMode: source.jurisdictionMode,
          jurisdictionId: source.jurisdictionId,
          effectiveStartDate: asUtc("2026-01-01"),
          description: source.description,
          legionellaIntervalDays: 14,
          internalTargetIntervalDays: 10,
          rules: {
            create: source.rules.map((rule) => ({
              id: `${copiedId}-${rule.id}`,
              revision: rule.revision + 1,
              requirementType: rule.requirementType,
              ruleName: rule.ruleName,
              sourceAuthority: rule.sourceAuthority,
              sourceCitation: rule.sourceCitation,
              isRegulatoryRequirement: rule.isRegulatoryRequirement,
              isGuidanceRequirement: rule.isGuidanceRequirement,
              isCompanyPolicy: rule.isCompanyPolicy,
              isContractRequirement: rule.isContractRequirement,
              isPendingRegulation: rule.isPendingRegulation,
              frequencyDays:
                rule.requirementType === "ROUTINE_LEGIONELLA_SAMPLE"
                  ? 14
                  : rule.frequencyDays,
              minimumDaysAfterTrigger: rule.minimumDaysAfterTrigger,
              maximumDaysAfterTrigger: rule.maximumDaysAfterTrigger,
              dueDateCalculation: rule.dueDateCalculation,
              appliesWhenOperating: rule.appliesWhenOperating,
              appliesWhenPartiallyOperating: rule.appliesWhenPartiallyOperating,
              appliesWhenSeasonal: rule.appliesWhenSeasonal,
              appliesWhenShutdown: rule.appliesWhenShutdown,
              triggerActivityType: rule.triggerActivityType,
              createsFollowUpRequirement: rule.createsFollowUpRequirement,
              followUpRequirementType: rule.followUpRequirementType,
              warningDays: rule.warningDays,
              criticalDays: rule.criticalDays,
              enabled: rule.enabled,
              notes: rule.notes,
            })),
          },
        },
      });
      await tx.towerRuleAssignment.updateMany({
        where: { coolingTowerSystemId: towerA.system.id },
        data: { ruleProfileId: copiedId },
      });
      await tx.coolingTowerSystem.update({
        where: { id: towerA.system.id },
        data: { ruleProfileId: copiedId },
      });
      await rebuildSystemComplianceProjections(
        tx,
        towerA.system.id,
        "2026-06-05",
      );
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, towerB.system.id, "2026-06-05"),
    );

    const [deadlineA, deadlineB] = await Promise.all([
      db!.sampleObligation.findFirstOrThrow({
        where: {
          coolingTowerSystemId: towerA.system.id,
          obligationType: "ROUTINE_OPERATING_SAMPLE",
        },
      }),
      db!.sampleObligation.findFirstOrThrow({
        where: {
          coolingTowerSystemId: towerB.system.id,
          obligationType: "ROUTINE_OPERATING_SAMPLE",
        },
      }),
    ]);
    expect(dateOnly(deadlineA.latestDueDate!)).toBe("2026-06-15");
    expect(dateOnly(deadlineB.latestDueDate!)).toBe(
      dateOnly(baselineB.latestDueDate!),
    );
    expect(deadlineB.ruleSetVersion).not.toContain(copiedId);
  }, 30_000);

  it("links on-time and late portal submissions without moving sampling", async () => {
    const tower = await createTower({
      label: "late-portal",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const firstSample = await recordSample(
      tower.system.id,
      tower.user.id,
      "2026-06-01",
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-06-20"),
    );
    const latePortal = await db!.reportingObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "PORTAL_SAMPLE_DATE",
        triggerEventId: firstSample.id,
      },
    });
    const routineBefore = await db!.sampleObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "ROUTINE_OPERATING_SAMPLE",
      },
    });
    const lateReport = await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: tower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2026-06-10"),
        recordedById: tower.user.id,
        details: {
          reportType: "PORTAL_SAMPLE_DATE",
          reportingObligationId: latePortal.id,
          triggeringEventId: firstSample.id,
        },
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-06-20"),
    );
    const completedLate = await db!.reportingObligation.findUniqueOrThrow({
      where: { id: latePortal.id },
    });
    expect(completedLate.status).toBe("COMPLETED");
    expect(completedLate.completedByEventId).toBe(lateReport.id);
    expect(dateOnly(completedLate.latestDueDate!)).toBe(
      dateOnly(latePortal.latestDueDate!),
    );
    expect(
      await db!.reportingObligation.count({
        where: {
          id: latePortal.id,
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
        },
      }),
    ).toBe(0);
    expect(
      dateOnly(
        (
          await db!.sampleObligation.findUniqueOrThrow({
            where: { id: routineBefore.id },
          })
        ).latestDueDate!,
      ),
    ).toBe(dateOnly(routineBefore.latestDueDate!));

    await db!.serviceEvent.update({
      where: { id: lateReport.id },
      data: { status: "CORRECTED" },
    });
    const replacement = await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: tower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2026-06-11"),
        recordedById: tower.user.id,
        correctedFromEventId: lateReport.id,
        details: lateReport.details!,
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-06-20"),
    );
    expect(
      (
        await db!.reportingObligation.findUniqueOrThrow({
          where: { id: latePortal.id },
        })
      ).completedByEventId,
    ).toBe(replacement.id);

    await db!.serviceEvent.update({
      where: { id: replacement.id },
      data: { status: "VOIDED" },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-06-20"),
    );
    expect(
      await db!.reportingObligation.findUniqueOrThrow({
        where: { id: latePortal.id },
      }),
    ).toMatchObject({ status: "MISSED", completedByEventId: null });

    const secondSample = await recordSample(
      tower.system.id,
      tower.user.id,
      "2026-07-01",
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-07-02"),
    );
    const onTimePortal = await db!.reportingObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "PORTAL_SAMPLE_DATE",
        triggerEventId: secondSample.id,
      },
    });
    const nextRoutine = await db!.sampleObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "ROUTINE_OPERATING_SAMPLE",
        triggerEventId: secondSample.id,
      },
    });
    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: tower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2026-07-04"),
        recordedById: tower.user.id,
        details: {
          reportType: "PORTAL_SAMPLE_DATE",
          reportingObligationId: onTimePortal.id,
          triggeringEventId: secondSample.id,
        },
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-07-04"),
    );
    expect(
      await db!.reportingObligation.findUniqueOrThrow({
        where: { id: onTimePortal.id },
      }),
    ).toMatchObject({ status: "COMPLETED" });
    expect(
      dateOnly(
        (
          await db!.sampleObligation.findUniqueOrThrow({
            where: { id: nextRoutine.id },
          })
        ).latestDueDate!,
      ),
    ).toBe(dateOnly(nextRoutine.latestDueDate!));
  }, 30_000);

  it("shows both new annual periods on January 1 without writing projections", async () => {
    const { system, organization, user } = await createTower({
      label: "calendar-rollover",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    await recordSample(system.id, user.id, "2026-06-01");
    const december = "2026-12-31";
    const january = "2027-01-01";
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, system.id, december),
    );
    const annualTypes = [
      "NYS_ANNUAL_CERTIFICATION",
      "SUMMERTIME_HYPERHALOGENATION_DUE",
    ];
    const readAnnual = async (today: string) => {
      const [row] = await complianceDashboardRows({
        organizationId: organization.id,
        systemId: system.id,
        includeMissed: true,
        today,
      });
      return row.openObligations.filter((item) =>
        annualTypes.includes(item.type),
      );
    };
    const prior = await readAnnual(december);
    expect(prior.map((item) => item.type)).toEqual(
      expect.arrayContaining(annualTypes),
    );
    const rolled = await readAnnual(january);
    expect(
      rolled
        .filter((item) => item.latest?.startsWith("2027-"))
        .map((item) => item.type),
    ).toEqual(expect.arrayContaining(annualTypes));
    expect(rolled.map((item) => item.id)).toEqual(
      expect.arrayContaining(prior.map((item) => item.id)),
    );
    const planning = await planningRows({
      organizationId: organization.id,
      systemId: system.id,
      today: january,
    });
    expect(JSON.stringify(planning)).toContain("2027-11-01");
    expect(
      await db!.reportingObligation.count({
        where: {
          coolingTowerSystemId: system.id,
          latestDueDate: { gte: asUtc(january) },
        },
      }),
    ).toBe(0);

    const certification = rolled.find(
      (item) =>
        item.type === "NYS_ANNUAL_CERTIFICATION" &&
        item.latest === "2027-11-01",
    )!;
    vi.stubEnv("TOWERTRACK_TEST_CLOCK", "enabled");
    vi.stubEnv("TOWERTRACK_TEST_DATE", january);
    try {
      await recordServiceEvent({
        user: { id: user.id, organizationId: organization.id, role: user.role },
        systemId: system.id,
        command: parseServiceEventCommand({
          eventType: "REPORT_SUBMITTED",
          eventDate: january,
          reportType: certification.type,
          reportingObligationId: certification.id,
          triggeringEventId: certification.trigger!.id,
        }),
      });
    } finally {
      vi.unstubAllEnvs();
    }

    const filed = await db!.reportingObligation.findUniqueOrThrow({
      where: { id: certification.id },
    });
    expect(filed.status).toBe("COMPLETED");
    expect(dateOnly(filed.latestDueDate!)).toBe("2027-11-01");
    const summer = rolled.find(
      (item) => item.type === annualTypes[1] && item.latest === "2027-08-31",
    )!;
    expect((await readAnnual(january)).map((item) => item.id)).toEqual(
      expect.arrayContaining([...prior.map((item) => item.id), summer.id]),
    );
  });

  it.each(["correction", "void", "backdate"] as const)(
    "documents the annual identity gap after first-event %s",
    async (change) => {
      const { system, organization, user } = await createTower({
        label: `annual-anchor-${change}`,
        profileId: "nys-only",
        configuration: "NYS_ONLY",
      });
      const first = await recordSample(system.id, user.id, "2026-06-01");
      await recordSample(system.id, user.id, "2026-07-01");
      const actor = { id: user.id, organizationId: organization.id };
      const annualRows = () =>
        db!.reportingObligation.findMany({
          where: {
            coolingTowerSystemId: system.id,
            obligationType: "NYS_ANNUAL_CERTIFICATION",
          },
        });
      await db!.$transaction((tx) =>
        rebuildSystemComplianceProjections(tx, system.id, "2026-12-31"),
      );
      const [prior] = await annualRows();
      expect(prior).toMatchObject({
        triggerEventId: first.id,
        status: "MISSED",
      });
      vi.stubEnv("TOWERTRACK_TEST_CLOCK", "enabled");
      vi.stubEnv("TOWERTRACK_TEST_DATE", "2027-01-01");
      try {
        if (change === "correction") {
          await correctServiceEvent({
            user: actor,
            eventId: first.id,
            reason: "Correct collection date",
            command: parseServiceEventCommand({
              eventType: first.eventType,
              eventDate: "2026-06-02",
            }),
          });
        } else if (change === "void") {
          await voidServiceEvent({
            user: actor,
            eventId: first.id,
            reason: "Duplicate entry",
          });
        } else {
          await recordSample(system.id, user.id, "2026-05-01");
          await db!.$transaction((tx) =>
            rebuildSystemComplianceProjections(tx, system.id, "2027-01-01"),
          );
        }
      } finally {
        vi.unstubAllEnvs();
      }
      const rows = await annualRows();
      expect(rows.some((item) => item.id === prior.id)).toBe(
        change === "backdate",
      );
      expect(
        rows.find((item) => dateOnly(item.latestDueDate!) === "2027-11-01")
          ?.triggerEventId,
      ).not.toBe(first.id);
    },
  );

  it("keeps an external performer and source when correcting a service event", async () => {
    const { system, organization, user } = await createTower({
      label: "external-correction",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    const performer = {
      performedByResponsibility: "OTHER_VENDOR" as const,
      externalProviderName: "Fictional Water Services",
      externalSource: "Vendor result sheet",
    };
    const original = await db!.serviceEvent.create({
      data: {
        ...performer,
        coolingTowerSystemId: system.id,
        eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        eventDate: asUtc("2026-06-01"),
        recordedById: user.id,
        details: performer,
      },
    });
    const { replacementId } = await correctServiceEvent({
      user: { id: user.id, organizationId: organization.id },
      eventId: original.id,
      reason: "Correct collection date",
      command: parseServiceEventCommand(
        {
          eventType: original.eventType,
          eventDate: "2026-06-02",
        },
        { today: "2026-12-31" },
      ),
    });
    expect(
      await db!.serviceEvent.findUniqueOrThrow({
        where: { id: replacementId },
      }),
    ).toMatchObject({
      ...performer,
      recordedById: user.id,
      details: performer,
    });
    const audit = await db!.auditLog.findFirstOrThrow({
      where: { entityId: original.id, action: "CORRECTED" },
    });
    expect(audit.previousValue).toMatchObject(performer);
    expect(audit.newValue).toMatchObject(performer);
  });

  it("keeps annual certification periods stable across late rollover and rebuilds", async () => {
    const onTimeTower = await createTower({
      label: "annual-on-time",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    await recordSample(
      onTimeTower.system.id,
      onTimeTower.user.id,
      "2026-06-01",
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(
        tx,
        onTimeTower.system.id,
        "2026-10-01",
      ),
    );
    const onTimeAnnual = await db!.reportingObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: onTimeTower.system.id,
        obligationType: "NYS_ANNUAL_CERTIFICATION",
        latestDueDate: asUtc("2026-11-01"),
      },
    });
    const onTimeSubmission = await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: onTimeTower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2026-10-15"),
        recordedById: onTimeTower.user.id,
        details: {
          reportType: "NYS_ANNUAL_CERTIFICATION",
          reportingObligationId: onTimeAnnual.id,
          triggeringEventId: onTimeAnnual.triggerEventId,
          certificationYear: 2026,
        },
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(
        tx,
        onTimeTower.system.id,
        "2026-10-15",
      ),
    );
    expect(
      await db!.reportingObligation.findUniqueOrThrow({
        where: { id: onTimeAnnual.id },
      }),
    ).toMatchObject({
      status: "COMPLETED",
      completedByEventId: onTimeSubmission.id,
    });

    const tower = await createTower({
      label: "annual-certification",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    await recordSample(tower.system.id, tower.user.id, "2026-06-01");
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2026-10-01"),
    );
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2027-01-10"),
    );
    const annual2026 = await db!.reportingObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "NYS_ANNUAL_CERTIFICATION",
        latestDueDate: asUtc("2026-11-01"),
      },
    });
    const annual2027 = await db!.reportingObligation.findFirstOrThrow({
      where: {
        coolingTowerSystemId: tower.system.id,
        obligationType: "NYS_ANNUAL_CERTIFICATION",
        latestDueDate: asUtc("2027-11-01"),
      },
    });
    expect(annual2026.id).not.toBe(annual2027.id);
    const lateSubmission = await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: tower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2027-01-10"),
        recordedById: tower.user.id,
        details: {
          reportType: "NYS_ANNUAL_CERTIFICATION",
          reportingObligationId: annual2026.id,
          triggeringEventId: annual2026.triggerEventId,
          certificationYear: 2026,
        },
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2027-01-10"),
    );
    expect(
      await db!.reportingObligation.findUniqueOrThrow({
        where: { id: annual2026.id },
      }),
    ).toMatchObject({
      status: "COMPLETED",
      completedByEventId: lateSubmission.id,
    });
    expect(
      (
        await db!.reportingObligation.findUniqueOrThrow({
          where: { id: annual2027.id },
        })
      ).status,
    ).not.toBe("COMPLETED");
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(tx, tower.system.id, "2027-01-10"),
    );
    expect(
      await db!.reportingObligation.count({
        where: {
          coolingTowerSystemId: tower.system.id,
          obligationType: "NYS_ANNUAL_CERTIFICATION",
          latestDueDate: asUtc("2026-11-01"),
        },
      }),
    ).toBe(1);

    const ambiguousTower = await createTower({
      label: "ambiguous-annual",
      profileId: "nys-only",
      configuration: "NYS_ONLY",
    });
    await recordSample(
      ambiguousTower.system.id,
      ambiguousTower.user.id,
      "2026-06-01",
    );
    await db!.serviceEvent.create({
      data: {
        coolingTowerSystemId: ambiguousTower.system.id,
        eventType: "REPORT_SUBMITTED",
        eventDate: asUtc("2027-01-10"),
        recordedById: ambiguousTower.user.id,
        details: { reportType: "NYS_ANNUAL_CERTIFICATION" },
      },
    });
    await db!.$transaction((tx) =>
      rebuildSystemComplianceProjections(
        tx,
        ambiguousTower.system.id,
        "2027-01-10",
      ),
    );
    expect(
      await db!.reportingObligation.count({
        where: {
          coolingTowerSystemId: ambiguousTower.system.id,
          obligationType: "NYS_ANNUAL_CERTIFICATION",
          status: "COMPLETED",
        },
      }),
    ).toBe(0);
  }, 30_000);

  it("serializes sample voids and linked-result writes in either order", async () => {
    const tower = await createTower({
      label: "concurrency",
      profileId: "nyc-2026",
      configuration: "NYC_AND_NYS",
    });
    const first = new PrismaClient({ datasourceUrl: databaseUrl! });
    const second = new PrismaClient({ datasourceUrl: databaseUrl! });

    const runResultWrite = (
      sampleId: string,
      afterLock: () => Promise<void> = async () => {},
    ) =>
      first.$transaction(async (tx) => {
        await lockSystemCompliance(tx, tower.system.id);
        await afterLock();
        const sample = await tx.serviceEvent.findFirst({
          where: { id: sampleId, status: "ACTIVE" },
        });
        if (!sample) throw new Error("sample-not-active");
        return tx.serviceEvent.create({
          data: {
            coolingTowerSystemId: tower.system.id,
            eventType: "LEGIONELLA_RESULT_RECEIVED",
            eventDate: asUtc("2026-06-04"),
            recordedById: tower.user.id,
            details: { sampleEventId: sampleId, cfuPerMl: 1 },
          },
        });
      });
    const runSampleVoid = (
      sampleId: string,
      afterLock: () => Promise<void> = async () => {},
    ) =>
      second.$transaction(async (tx) => {
        await lockSystemCompliance(tx, tower.system.id);
        await afterLock();
        const results = await tx.serviceEvent.findMany({
          where: {
            coolingTowerSystemId: tower.system.id,
            eventType: "LEGIONELLA_RESULT_RECEIVED",
            status: "ACTIVE",
          },
        });
        if (
          results.some(
            (result) =>
              (result.details as { sampleEventId?: unknown } | null)
                ?.sampleEventId === sampleId,
          )
        )
          throw new Error("linked-result-active");
        return tx.serviceEvent.updateMany({
          where: { id: sampleId, status: "ACTIVE" },
          data: { status: "VOIDED" },
        });
      });

    const resultWinsSample = await recordSample(
      tower.system.id,
      tower.user.id,
      "2026-06-01",
    );
    let signalResultLock!: () => void;
    let releaseResultLock!: () => void;
    const resultLockAcquired = new Promise<void>((resolve) => {
      signalResultLock = resolve;
    });
    const resultLockRelease = new Promise<void>((resolve) => {
      releaseResultLock = resolve;
    });
    const resultFirst = runResultWrite(resultWinsSample.id, async () => {
      signalResultLock();
      await resultLockRelease;
    });
    await resultLockAcquired;
    const voidSecond = runSampleVoid(resultWinsSample.id);
    releaseResultLock();
    const resultWins = await Promise.allSettled([resultFirst, voidSecond]);
    expect(resultWins.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);

    const voidWinsSample = await recordSample(
      tower.system.id,
      tower.user.id,
      "2026-07-01",
    );
    let signalVoidLock!: () => void;
    let releaseVoidLock!: () => void;
    const voidLockAcquired = new Promise<void>((resolve) => {
      signalVoidLock = resolve;
    });
    const voidLockRelease = new Promise<void>((resolve) => {
      releaseVoidLock = resolve;
    });
    const voidFirst = runSampleVoid(voidWinsSample.id, async () => {
      signalVoidLock();
      await voidLockRelease;
    });
    await voidLockAcquired;
    const resultSecond = runResultWrite(voidWinsSample.id);
    releaseVoidLock();
    const voidWins = await Promise.allSettled([voidFirst, resultSecond]);
    expect(voidWins.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);

    const invalidLinks = await db!.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM "ServiceEvent" result
      JOIN "ServiceEvent" sample
        ON result.details->>'sampleEventId' = sample.id
      WHERE result."eventType" = 'LEGIONELLA_RESULT_RECEIVED'
        AND result.status = 'ACTIVE'
        AND sample.status = 'VOIDED'
        AND result."coolingTowerSystemId" = ${tower.system.id}
    `;
    expect(Number(invalidLinks[0].count)).toBe(0);
    await Promise.all([first.$disconnect(), second.$disconnect()]);
  }, 30_000);
});
