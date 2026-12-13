import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { addDays, asUtc } from "../lib/date";

// Run with tsx against a migrated and seeded, disposable PostgreSQL database.
// Set PERF_FIXTURE_ID from a previous run to reuse its synthetic records.
const url = process.env.DATABASE_URL;
const database = url ? new URL(url) : null;
if (
  !database ||
  database.pathname !== "/towertrack_perf_test" ||
  !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) ||
  database.searchParams.has("host")
)
  throw new Error("Use a disposable database named towertrack_perf_test.");

const today = "2026-07-13";
const db = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
let queries = 0;
db.$on("query", () => queries++);
(globalThis as { prisma?: PrismaClient }).prisma = db;

async function fixture() {
  const organizationId = `perf-${randomUUID()}`;
  const userId = `${organizationId}-user`;
  const customerIds = Array.from(
    { length: 10 },
    (_, i) => `${organizationId}-customer-${i}`,
  );
  const buildingIds = Array.from(
    { length: 50 },
    (_, i) => `${organizationId}-building-${i}`,
  );
  const towerIds = Array.from(
    { length: 1000 },
    (_, i) => `${organizationId}-${i}`,
  );
  await db.organization.create({
    data: { id: organizationId, name: "Synthetic benchmark" },
  });
  await db.user.create({
    data: {
      id: userId,
      organizationId,
      email: `${userId}@example.test`,
      name: "Benchmark",
      passwordHash: "disabled",
      active: false,
    },
  });
  await db.customer.createMany({
    data: customerIds.map((id, i) => ({
      id,
      organizationId,
      name: `Synthetic customer ${i + 1}`,
      accountNumber: id,
    })),
  });
  await db.building.createMany({
    data: buildingIds.map((id, i) => ({
      id,
      customerId: customerIds[Math.floor(i / 5)],
      buildingName: `Synthetic building ${i + 1}`,
      streetAddress: `${i + 1} Synthetic Way`,
      city: "New York",
      state: "NY",
      postalCode: "10001",
      routeZone: "Benchmark",
    })),
  });
  const [nys, nyc] = await Promise.all([
    db.ruleProfile.findUniqueOrThrow({ where: { id: "nys-only" } }),
    db.ruleProfile.findUniqueOrThrow({ where: { id: "nyc-2026" } }),
  ]);
  await db.coolingTowerSystem.createMany({
    data: towerIds.map((id, i) => {
      const profile = i % 2 ? nyc : nys;
      return {
        id,
        buildingId: buildingIds[Math.floor(i / 20)],
        internalJobNumber: id,
        systemName: `Tower ${i + 1}`,
        jurisdictionId: profile.jurisdictionId!,
        ruleProfileId: profile.id,
        ruleConfiguration: i % 2 ? "NYC_AND_NYS" : "NYS_ONLY",
        ruleConfigurationEffectiveDate: asUtc("2023-01-01"),
        operatingStatus: "OPERATING",
        operationPeriodType: "YEAR_ROUND",
        legionellaResponsibility: "OUR_COMPANY",
      };
    }),
  });
  const latest = addDays(today, -7);
  for (let i = 0; i < towerIds.length; i += 50) {
    const batch = towerIds.slice(i, i + 50);
    await db.serviceEvent.createMany({
      data: batch.flatMap((id) =>
        Array.from({ length: 78 }, (_, j) => ({
          id: `${id}-event-${j}`,
          coolingTowerSystemId: id,
          recordedById: userId,
          eventType:
            j % 13 === 12
              ? "CLEANING_COMPLETED"
              : "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
          eventDate: asUtc(addDays(latest, -j * 14)),
          notes: "Synthetic benchmark service record ".repeat(12),
        })),
      ),
    });
    await db.sampleObligation.createMany({
      data: batch.map((id) => ({
        id: `${id}-sample`,
        coolingTowerSystemId: id,
        triggerEventId: `${id}-event-0`,
        obligationType: "ROUTINE_OPERATING_SAMPLE",
        earliestDueDate: asUtc(addDays(latest, 1)),
        latestDueDate: asUtc(addDays(latest, 31)),
        reason: "Synthetic benchmark deadline",
        ruleSetVersion: "benchmark",
        sourceCitation: "Synthetic fixture",
      })),
    });
  }
  return { organizationId, towerIds, userId };
}

async function measure(label: string, run: () => Promise<number>) {
  const results = [];
  for (let i = 0; i < 4; i++) {
    const before = process.memoryUsage().heapUsed;
    const started = performance.now();
    queries = 0;
    const rows = await run();
    if (i > 0)
      results.push({
        ms: Math.round(performance.now() - started),
        queries,
        rows,
        heapDeltaMiB: Number(
          ((process.memoryUsage().heapUsed - before) / 2 ** 20).toFixed(1),
        ),
      });
  }
  results.sort((a, b) => a.ms - b.ms);
  console.log(
    JSON.stringify({
      label,
      median: results[1],
      samplesMs: results.map((item) => item.ms),
    }),
  );
}

async function measureTransaction(
  label: string,
  run: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  await measure(label, async () => {
    const rollback = new Error("benchmark rollback");
    await db
      .$transaction(
        async (tx) => {
          await run(tx);
          throw rollback;
        },
        { timeout: 30_000 },
      )
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    return 1;
  });
}

async function main() {
  const [
    { complianceDashboardRows, planningRows },
    { buildTowerDeadlineRows, filterTowerDeadlineRows },
    { lockSystemCompliance, rebuildSystemComplianceProjections },
    { searchTowers },
    { analyzeLegacyWorkbook },
  ] = await Promise.all([
    import("../lib/queries"),
    import("../lib/deadline-view"),
    import("../lib/obligation-projections"),
    import("../lib/tower-search"),
    import("../lib/legacy-import/parser"),
  ]);
  const existing = process.env.PERF_FIXTURE_ID;
  const { organizationId, towerIds, userId } = existing
    ? {
        organizationId: existing,
        towerIds: Array.from({ length: 1000 }, (_, i) => `${existing}-${i}`),
        userId: `${existing}-user`,
      }
    : await fixture();
  const towerCount = await db.coolingTowerSystem.count({
    where: { id: { in: towerIds }, building: { customer: { organizationId } } },
  });
  if (towerCount !== towerIds.length)
    throw new Error(
      `Expected ${towerIds.length} synthetic towers, found ${towerCount}.`,
    );
  console.log(`PERF_FIXTURE_ID=${organizationId}`);
  for (const count of [100, 500, 1000]) {
    const scope = {
      organizationId,
      today,
      systemIds: towerIds.slice(0, count),
    };
    await measure(
      `planning ${count}`,
      async () => (await planningRows(scope)).length,
    );
    await measure(
      `dashboard ${count}`,
      async () => (await complianceDashboardRows(scope)).length,
    );
    await measure(
      `deadlines ${count}`,
      async () =>
        filterTowerDeadlineRows(
          buildTowerDeadlineRows(
            await complianceDashboardRows({ ...scope, includeMissed: true }),
            today,
          ),
          today,
          {
            period: "ALL",
            action: "ALL",
            schedule: "ALL",
            responsibility: "OUR_COMPANY",
            search: "",
          },
        ).length,
    );
  }
  const systemId = towerIds[0];
  await measure(
    "single tower dashboard data",
    async () =>
      (await complianceDashboardRows({ organizationId, today, systemId }))
        .length,
  );
  await measure(
    "global search 1000",
    async () => (await searchTowers(organizationId, ["Tower", "10"])).length,
  );
  const workbook = await readFile(
    "tests/fixtures/legacy-import-sanitized.xlsx",
  );
  await measure(
    "legacy workbook parse",
    async () =>
      (await analyzeLegacyWorkbook(workbook, "benchmark.xlsx")).rows.length,
  );
  await measureTransaction("rebuild 78 events", (tx) =>
    rebuildSystemComplianceProjections(tx, systemId, today),
  );
  await measureTransaction("record sample + audit + rebuild", async (tx) => {
    await lockSystemCompliance(tx, systemId);
    const event = await tx.serviceEvent.create({
      data: {
        coolingTowerSystemId: systemId,
        recordedById: userId,
        eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        eventDate: asUtc(today),
      },
    });
    await tx.auditLog.create({
      data: {
        entityType: "ServiceEvent",
        entityId: event.id,
        action: "BENCHMARK",
        reason: "Synthetic benchmark",
        changedById: userId,
      },
    });
    await rebuildSystemComplianceProjections(tx, systemId, today);
  });
  await measureTransaction("correct sample + audit + rebuild", async (tx) => {
    await lockSystemCompliance(tx, systemId);
    const original = await tx.serviceEvent.update({
      where: { id: `${systemId}-event-0` },
      data: { status: "CORRECTED" },
    });
    const replacement = await tx.serviceEvent.create({
      data: {
        coolingTowerSystemId: systemId,
        recordedById: userId,
        eventType: original.eventType,
        eventDate: asUtc(addDays(today, -6)),
        correctedFromEventId: original.id,
      },
    });
    await tx.auditLog.create({
      data: {
        entityType: "ServiceEvent",
        entityId: original.id,
        action: "CORRECTED",
        reason: "Synthetic benchmark",
        changedById: userId,
        relatedReplacementId: replacement.id,
      },
    });
    await rebuildSystemComplianceProjections(tx, systemId, today);
  });
  const [{ connections }] = await db.$queryRaw<Array<{ connections: number }>>`
    SELECT count(*)::integer AS connections FROM pg_stat_activity WHERE datname = current_database()
  `;
  console.log(JSON.stringify({ connectionsAfterRun: connections }));
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
