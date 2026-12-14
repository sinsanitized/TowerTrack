import { asUtc, dateOnly } from "@/lib/date";
import { sampleObligationsCoveredByEvent } from "@/lib/obligation-engine";
import type { ProjectionTransaction } from "@/lib/compliance-projection/context";

export async function prepareProjectionRebuild(
  tx: ProjectionTransaction,
  systemId: string,
  today: string,
) {
  // Audit records remain immutable, but projections from corrected or voided
  // events must not survive a rebuild.
  await Promise.all([
    tx.sampleObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        OR: [
          { triggerEvent: { status: { not: "ACTIVE" } } },
          {
            completedByEventId: { not: null },
            completedByEvent: { status: { not: "ACTIVE" } },
          },
        ],
      },
    }),
    tx.inspectionObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        OR: [
          { triggerEvent: { status: { not: "ACTIVE" } } },
          { completedByEvent: { status: { not: "ACTIVE" } } },
        ],
      },
    }),
    tx.reportingObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        OR: [
          { triggerEvent: { status: { not: "ACTIVE" } } },
          {
            completedByEventId: { not: null },
            completedByEvent: { status: { not: "ACTIVE" } },
          },
        ],
      },
    }),
    tx.maintenanceObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        triggerEvent: { status: { not: "ACTIVE" } },
      },
    }),
  ]);

  await tx.reportingObligation.updateMany({
    where: {
      coolingTowerSystemId: systemId,
      obligationType: {
        in: ["NYS_ANNUAL_CERTIFICATION", "SUMMERTIME_HYPERHALOGENATION_DUE"],
      },
      status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
      latestDueDate: { lt: asUtc(today) },
    },
    data: { status: "MISSED" },
  });

  const priorMissedRows = await Promise.all([
    tx.sampleObligation.findMany({
      where: { coolingTowerSystemId: systemId, status: "MISSED" },
      select: { id: true },
    }),
    tx.inspectionObligation.findMany({
      where: { coolingTowerSystemId: systemId, status: "MISSED" },
      select: { id: true },
    }),
    tx.reportingObligation.findMany({
      where: { coolingTowerSystemId: systemId, status: "MISSED" },
      select: { id: true },
    }),
    tx.maintenanceObligation.findMany({
      where: { coolingTowerSystemId: systemId, status: "MISSED" },
      select: { id: true },
    }),
  ]);
  const previouslyMissedIds = new Set(
    priorMissedRows.flat().map(({ id }) => id),
  );

  await Promise.all([
    tx.sampleObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { notIn: ["COMPLETED", "MISSED"] },
      },
    }),
    tx.inspectionObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { notIn: ["COMPLETED", "MISSED"] },
      },
    }),
    tx.reportingObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { notIn: ["COMPLETED", "MISSED"] },
      },
    }),
    tx.maintenanceObligation.deleteMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { notIn: ["COMPLETED", "MISSED"] },
      },
    }),
    tx.labResult.deleteMany({ where: { coolingTowerSystemId: systemId } }),
    tx.operatingPeriod.deleteMany({
      where: { coolingTowerSystemId: systemId },
    }),
  ]);

  return previouslyMissedIds;
}

export async function completeCoveredSamples(
  tx: ProjectionTransaction,
  systemId: string,
  eventId: string,
  collectionDate: string,
  sampleKind: "LEGIONELLA" | "BACTERIOLOGICAL" = "LEGIONELLA",
) {
  const open = await tx.sampleObligation.findMany({
    where: {
      coolingTowerSystemId: systemId,
      status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
    },
  });
  const covered = sampleObligationsCoveredByEvent(
    {
      type:
        sampleKind === "BACTERIOLOGICAL"
          ? "BACTERIOLOGICAL_SAMPLE_COLLECTED"
          : "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
      date: collectionDate,
    },
    open.map((obligation) => ({
      id: obligation.id,
      type: obligation.obligationType,
      earliest: obligation.earliestDueDate
        ? dateOnly(obligation.earliestDueDate)
        : null,
      latest: obligation.latestDueDate
        ? dateOnly(obligation.latestDueDate)
        : null,
      status: obligation.status,
      sourceCitation: obligation.sourceCitation,
    })),
  );
  if (covered.length)
    await tx.sampleObligation.updateMany({
      where: { id: { in: covered.map(({ id }) => id) } },
      data: { status: "COMPLETED", completedByEventId: eventId },
    });
}

export async function markOverdueAsMissed(
  tx: ProjectionTransaction,
  systemId: string,
  today: string,
) {
  const change = {
    where: {
      coolingTowerSystemId: systemId,
      status: "OVERDUE" as const,
      latestDueDate: { lt: asUtc(today) },
    },
    data: { status: "MISSED" as const },
  };
  await Promise.all([
    tx.sampleObligation.updateMany(change),
    tx.inspectionObligation.updateMany(change),
    tx.reportingObligation.updateMany(change),
    tx.maintenanceObligation.updateMany(change),
  ]);
}
