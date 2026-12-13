import { asUtc } from "@/lib/date";
import type { PrismaClient } from "@prisma/client";
import type { ProjectionTransaction } from "@/lib/compliance-projection/context";
import {
  lockSystemCompliance,
  rebuildSystemComplianceProjections,
} from "@/lib/obligation-projections";

const obligationFields = {
  id: true,
  triggerEventId: true,
  earliestDueDate: true,
  targetStartDate: true,
  targetEndDate: true,
  latestDueDate: true,
  status: true,
  priority: true,
  ruleSetVersion: true,
  sourceCitation: true,
  completedByEventId: true,
} as const;

async function snapshot(tx: ProjectionTransaction, systemId: string) {
  const obligations = {
    where: { coolingTowerSystemId: systemId },
    orderBy: { id: "asc" },
  } as const;
  const [
    samples,
    inspections,
    reports,
    maintenance,
    labResults,
    operatingPeriods,
    status,
    tower,
  ] = await Promise.all([
    tx.sampleObligation.findMany({
      ...obligations,
      select: { ...obligationFields, obligationType: true },
    }),
    tx.inspectionObligation.findMany({
      ...obligations,
      select: obligationFields,
    }),
    tx.reportingObligation.findMany({
      ...obligations,
      select: { ...obligationFields, obligationType: true },
    }),
    tx.maintenanceObligation.findMany({
      ...obligations,
      select: { ...obligationFields, obligationType: true },
    }),
    tx.labResult.findMany({
      where: obligations.where,
      orderBy: { sourceEventId: "asc" },
      select: {
        sourceEventId: true,
        sampleEventId: true,
        cfuPerMl: true,
        level: true,
        receivedDate: true,
        receivedAt: true,
        parentResult: { select: { sourceEventId: true } },
        correctiveActionDueAt: true,
        remediationDueAt: true,
        chainClosed: true,
      },
    }),
    tx.operatingPeriod.findMany({
      where: obligations.where,
      orderBy: [
        { startDate: "asc" },
        { startupEventId: "asc" },
        { shutdownEventId: "asc" },
      ],
      select: {
        startDate: true,
        endDate: true,
        startupEventId: true,
        shutdownEventId: true,
      },
    }),
    tx.complianceStatus.findUnique({
      where: obligations.where,
      select: {
        risk: true,
        plainEnglishStatus: true,
        explanation: true,
        asOfDate: true,
      },
    }),
    tx.coolingTowerSystem.findUniqueOrThrow({
      where: { id: systemId },
      select: {
        operatingStatus: true,
        actualStartupDate: true,
        actualShutdownDate: true,
      },
    }),
  ]);
  return {
    samples,
    inspections,
    reports,
    maintenance,
    labResults,
    operatingPeriods,
    status,
    tower,
  };
}

export function assertLocalProjectionRestore(url: string) {
  const target = new URL(url);
  if (
    !["postgres:", "postgresql:"].includes(target.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    !/(^|[_-])(restore|test|e2e)([_-]|$)/i.test(target.pathname.slice(1)) ||
    target.searchParams.has("host")
  )
    throw new Error("Use a local, disposable restore/test database.");
}

export async function compareProjectionOnRestore(
  database: PrismaClient,
  systemId: string,
  today: string,
) {
  const rolledBack = new Error("Discard projection comparison");
  let differences: string[] = [];
  try {
    await database.$transaction(
      async (tx) => {
        await lockSystemCompliance(tx, systemId);
        const future = await tx.serviceEvent.findFirst({
          where: {
            coolingTowerSystemId: systemId,
            status: "ACTIVE",
            eventDate: { gt: asUtc(today) },
          },
          select: { id: true },
        });
        if (future)
          throw new Error("The comparison date precedes an active event.");

        const before = await snapshot(tx, systemId);
        await rebuildSystemComplianceProjections(tx, systemId, today);
        const after = await snapshot(tx, systemId);
        differences = (
          Object.keys(before) as Array<keyof typeof before>
        ).filter(
          (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
        );
        throw rolledBack;
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (error !== rolledBack) throw error;
  }
  return differences;
}
