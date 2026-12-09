import { asUtc, dateOnly } from "@/lib/date";
import {
  projectEventObligations,
  type RegulatoryEventInput,
  type TowerRuleConfig,
} from "@/lib/obligation-engine";
import { shouldTrackSampleObligation } from "@/lib/service-responsibility";
import type {
  ProjectionSystem,
  ProjectionTransaction,
} from "@/lib/compliance-projection/context";
import {
  detailBoolean,
  detailNumber,
  detailString,
  obligationData,
} from "@/lib/compliance-projection/data";
import { completeCoveredSamples } from "@/lib/compliance-projection/lifecycle";

type ReplayInput = {
  tx: ProjectionTransaction;
  system: ProjectionSystem;
  recordedSamples: ProjectionSystem["serviceEvents"];
  today: string;
  initiallyOperating: boolean;
  previouslyMissedIds: ReadonlySet<string>;
  ruleConfigForDate: (date: string, operating: boolean) => TowerRuleConfig;
};

export async function replayServiceEvents({
  tx,
  system,
  recordedSamples,
  today,
  initiallyOperating,
  previouslyMissedIds,
  ruleConfigForDate,
}: ReplayInput) {
  let operating = initiallyOperating;
  let openPeriodId: string | null = null;
  let latestOpenLabResultId: string | null = null;
  const usedSampleEventIds = new Set<string>();

  for (const stored of system.serviceEvents) {
    const event: RegulatoryEventInput = {
      id: stored.id,
      type: stored.eventType,
      date: dateOnly(stored.eventDate),
      timestamp: stored.eventTimestamp?.toISOString() ?? null,
      cfuPerMl: detailNumber(stored.details, "cfuPerMl"),
      residualRestoredWithin3Days: detailBoolean(
        stored.details,
        "residualRestoredWithin3Days",
      ),
      reportType: detailString(stored.details, "reportType"),
      reportingObligationId: detailString(
        stored.details,
        "reportingObligationId",
      ),
      triggeringEventId: detailString(stored.details, "triggeringEventId"),
    };

    if (event.type === "STARTUP") {
      operating = true;
      const period = await tx.operatingPeriod.create({
        data: {
          coolingTowerSystemId: system.id,
          startDate: stored.eventDate,
          startupEventId: stored.id,
        },
      });
      openPeriodId = period.id;
    } else if (event.type === "SHUTDOWN") {
      operating = false;
      await tx.sampleObligation.updateMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: "ROUTINE_OPERATING_SAMPLE",
          OR: [
            { status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] } },
            // A previous rebuild may have marked a post-shutdown deadline missed.
            { status: "MISSED", latestDueDate: { gte: stored.eventDate } },
          ],
        },
        data: { status: "SUPERSEDED" },
      });
      if (openPeriodId)
        await tx.operatingPeriod.update({
          where: { id: openPeriodId },
          data: { endDate: stored.eventDate, shutdownEventId: stored.id },
        });
      openPeriodId = null;
    }

    if (event.type === "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED")
      await completeCoveredSamples(tx, system.id, event.id, event.date);
    if (event.type === "BACTERIOLOGICAL_SAMPLE_COLLECTED")
      await completeCoveredSamples(
        tx,
        system.id,
        event.id,
        event.date,
        "BACTERIOLOGICAL",
      );

    if (event.type === "QUARTERLY_INSPECTION_COMPLETED") {
      const open = await tx.inspectionObligation.findMany({
        where: {
          coolingTowerSystemId: system.id,
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
        },
      });
      const covered = open.filter(
        (item) =>
          (!item.earliestDueDate ||
            dateOnly(item.earliestDueDate) <= event.date) &&
          (!item.latestDueDate || dateOnly(item.latestDueDate) >= event.date),
      );
      if (covered.length)
        await tx.inspectionObligation.updateMany({
          where: { id: { in: covered.map(({ id }) => id) } },
          data: { status: "COMPLETED", completedByEventId: event.id },
        });
    }

    if (event.type === "REPORT_SUBMITTED" && event.reportType) {
      await tx.reportingObligation.updateMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: event.reportType,
          ...(event.reportingObligationId
            ? { id: event.reportingObligationId }
            : { id: "__unresolved_legacy_reporting_period__" }),
          ...(event.triggeringEventId
            ? { triggerEventId: event.triggeringEventId }
            : {}),
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
          earliestDueDate: { lte: stored.eventDate },
        },
        data: { status: "COMPLETED", completedByEventId: event.id },
      });
    }

    if (
      event.type === "WEEKLY_BIOLOGICAL_INDICATOR_RESULT" &&
      event.residualRestoredWithin3Days != null
    ) {
      await tx.reportingObligation.updateMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: "BIOLOGICAL_INDICATOR_RESIDUAL_MONITORING",
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
          earliestDueDate: { lte: stored.eventDate },
          OR: [
            { latestDueDate: null },
            { latestDueDate: { gte: stored.eventDate } },
          ],
        },
        data: { status: "COMPLETED", completedByEventId: event.id },
      });
    }

    const completedFieldActionTypes =
      event.type === "HIGH_LEGIONELLA_DISINFECTION"
        ? [
            "LEVEL_2_CORRECTIVE_ACTION",
            "LEVEL_3_CORRECTIVE_ACTION",
            "LEVEL_4_CORRECTIVE_ACTION",
          ]
        : event.type === "FULL_REMEDIATION"
          ? ["LEVEL_4_FULL_REMEDIATION"]
          : [];
    if (completedFieldActionTypes.length)
      await tx.reportingObligation.updateMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: { in: completedFieldActionTypes },
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
          earliestDueDate: { lte: stored.eventDate },
          OR: [
            { latestDueDate: null },
            { latestDueDate: { gte: stored.eventDate } },
          ],
        },
        data: { status: "COMPLETED", completedByEventId: event.id },
      });

    if (
      event.type === "HIGH_LEGIONELLA_DISINFECTION" ||
      event.type === "FULL_REMEDIATION"
    ) {
      await tx.sampleObligation.updateMany({
        where: {
          coolingTowerSystemId: system.id,
          obligationType: { startsWith: "LEGIONELLA_", endsWith: "_RETEST" },
          status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
        },
        data: { status: "SUPERSEDED" },
      });
    }

    const projection = projectEventObligations(
      event,
      ruleConfigForDate(event.date, operating),
    );
    for (const obligation of projection.sample) {
      if (!shouldTrackSampleObligation(obligation.obligationType, system))
        continue;
      await tx.sampleObligation.createMany({
        data: [
          {
            ...obligationData(
              obligation,
              system.id,
              today,
              "SAMPLE",
              previouslyMissedIds,
            ),
            obligationType: obligation.obligationType,
          },
        ],
        skipDuplicates: true,
      });
    }
    for (const obligation of projection.inspection)
      await tx.inspectionObligation.createMany({
        data: [
          obligationData(
            obligation,
            system.id,
            today,
            "INSPECTION",
            previouslyMissedIds,
          ),
        ],
        skipDuplicates: true,
      });
    for (const obligation of projection.reporting)
      await tx.reportingObligation.createMany({
        data: [
          {
            ...obligationData(
              obligation,
              system.id,
              today,
              "REPORTING_ACTION",
              previouslyMissedIds,
            ),
            obligationType: obligation.obligationType,
          },
        ],
        skipDuplicates: true,
      });
    for (const obligation of projection.maintenance)
      await tx.maintenanceObligation.createMany({
        data: [
          {
            ...obligationData(
              obligation,
              system.id,
              today,
              "MAINTENANCE",
              previouslyMissedIds,
            ),
            obligationType: obligation.obligationType,
          },
        ],
        skipDuplicates: true,
      });

    if (projection.labResult) {
      const explicitSampleEventId = detailString(
        stored.details,
        "sampleEventId",
      );
      const explicitSample = explicitSampleEventId
        ? recordedSamples.find(
            (candidate) =>
              candidate.id === explicitSampleEventId &&
              candidate.eventDate <= stored.eventDate,
          )
        : null;
      const sampleEventId =
        explicitSample && !usedSampleEventIds.has(explicitSample.id)
          ? explicitSample.id
          : undefined;
      if (!sampleEventId) continue;
      usedSampleEventIds.add(sampleEventId);
      const labResult: { id: string } = await tx.labResult.create({
        data: {
          coolingTowerSystemId: system.id,
          sourceEventId: stored.id,
          sampleEventId,
          cfuPerMl: projection.labResult.cfuPerMl,
          level: projection.labResult.level,
          receivedDate: stored.eventDate,
          receivedAt: asUtc(projection.labResult.receivedAt),
          parentResultId: latestOpenLabResultId,
          correctiveActionDueAt: projection.labResult.correctiveActionDueAt
            ? new Date(projection.labResult.correctiveActionDueAt)
            : null,
          remediationDueAt: projection.labResult.remediationDueAt
            ? new Date(projection.labResult.remediationDueAt)
            : null,
          chainClosed: projection.labResult.chainClosed,
        },
      });
      if (projection.labResult.chainClosed) {
        if (latestOpenLabResultId)
          await tx.labResult.update({
            where: { id: latestOpenLabResultId },
            data: { chainClosed: true },
          });
        latestOpenLabResultId = null;
      } else {
        latestOpenLabResultId = labResult.id;
      }
    }
  }

  await reconcileStartupCleaning(tx, system, today);
  return operating;
}

async function reconcileStartupCleaning(
  tx: ProjectionTransaction,
  system: ProjectionSystem,
  today: string,
) {
  const obligations = await tx.maintenanceObligation.findMany({
    where: {
      coolingTowerSystemId: system.id,
      obligationType: "STARTUP_CLEANING_DISINFECTION",
    },
  });
  const cleanings = system.serviceEvents.filter((event) =>
    ["STARTUP_CLEANING_DISINFECTION", "CLEANING_COMPLETED"].includes(
      event.eventType,
    ),
  );
  for (const obligation of obligations) {
    const qualifyingCleaning = cleanings.find(
      (event) =>
        (!obligation.earliestDueDate ||
          event.eventDate >= obligation.earliestDueDate) &&
        (!obligation.latestDueDate ||
          event.eventDate <= obligation.latestDueDate),
    );
    await tx.maintenanceObligation.update({
      where: { id: obligation.id },
      data: qualifyingCleaning
        ? { status: "COMPLETED", completedByEventId: qualifyingCleaning.id }
        : {
            status:
              obligation.latestDueDate &&
              dateOnly(obligation.latestDueDate) <= today
                ? "OVERDUE"
                : obligation.status,
            completedByEventId: null,
          },
    });
  }
}
