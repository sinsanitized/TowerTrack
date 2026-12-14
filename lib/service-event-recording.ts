import { createHash } from "node:crypto";
import { missingAnnualReporting } from "@/lib/compliance-projection/annual-reporting";
import { ObligationStatus, type Prisma, UserRole } from "@prisma/client";
import { asUtc, dateOnly, todayDateOnly } from "@/lib/date";
import { db } from "@/lib/db";
import {
  lockSystemCompliance,
  rebuildSystemComplianceProjections,
} from "@/lib/obligation-projections";
import type { ServiceEventCommand } from "@/lib/service-event-command";
import {
  assertNoCleaningHyperConflict,
  assertValidLabResultSample,
  eventDetailsObject,
} from "@/lib/service-event-validation";

function submissionFingerprint(command: ServiceEventCommand) {
  const details = Object.entries(command.details).sort(([a], [b]) =>
    a.localeCompare(b, "en"),
  );
  const payload = JSON.stringify([
    command.eventType,
    command.eventDate,
    command.eventTimestamp?.toISOString() ?? null,
    details,
    command.notes,
  ]);
  return `v1:${createHash("sha256").update(payload).digest("hex")}`;
}

export async function recordServiceEvent({
  user,
  systemId,
  command,
  submissionId,
}: {
  user: { id: string; organizationId: string; role: UserRole };
  systemId: string;
  command: ServiceEventCommand;
  submissionId?: string;
}) {
  if (
    command.eventType === "BACTERIOLOGICAL_SAMPLE_COLLECTED" &&
    user.role !== UserRole.ADMIN &&
    user.role !== UserRole.OPERATIONS_MANAGER
  )
    throw new Error(
      "Routine bacteriological sampling is owner managed and may only be confirmed by an authorized office user.",
    );
  const fingerprint = submissionId ? submissionFingerprint(command) : null;
  return db.$transaction(
    async (tx) => {
      await lockSystemCompliance(tx, systemId);
      const eventSystem = await tx.coolingTowerSystem.findFirstOrThrow({
        where: {
          id: systemId,
          building: { customer: { organizationId: user.organizationId } },
        },
        select: {
          legionellaResponsibility: true,
          bacteriologicalResponsibility: true,
          legionellaVendorName: true,
        },
      });
      if (submissionId) {
        const prior = await tx.serviceEvent.findFirst({
          where: {
            coolingTowerSystemId: systemId,
            recordedById: user.id,
            submissionId,
          },
          select: { id: true, status: true, details: true },
        });
        if (prior) {
          const stored = eventDetailsObject(
            prior.details,
          ).submissionFingerprint;
          if (!stored) return { submissionConflict: "unverified" } as const;
          if (stored !== fingerprint)
            return { submissionConflict: "changed" } as const;
          if (prior.status !== "ACTIVE")
            return { submissionConflict: "inactive" } as const;
          return { duplicateEventId: prior.id };
        }
      }

      if (
        ([
          "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
          "LEGIONELLA_RESULT_RECEIVED",
        ].includes(command.eventType) &&
          eventSystem.legionellaResponsibility === "CUSTOMER") ||
        (command.eventType === "BACTERIOLOGICAL_SAMPLE_COLLECTED" &&
          eventSystem.bacteriologicalResponsibility === "CUSTOMER")
      )
        throw new Error(
          "Customer-managed sampling is not recorded in TowerTrack.",
        );
      const isLegionellaEvent = [
        "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        "LEGIONELLA_RESULT_RECEIVED",
      ].includes(command.eventType);
      if (
        isLegionellaEvent &&
        eventSystem.legionellaResponsibility === "NOT_TRACKED"
      )
        throw new Error(
          "Legionella is not tracked in TowerTrack for this tower.",
        );
      if (
        isLegionellaEvent &&
        eventSystem.legionellaResponsibility !== "OUR_COMPANY" &&
        user.role !== UserRole.ADMIN &&
        user.role !== UserRole.OPERATIONS_MANAGER
      )
        throw new Error(
          "External Legionella information may only be recorded by an authorized office user.",
        );
      const performedBy = command.details.performedByResponsibility;
      if (
        isLegionellaEvent &&
        eventSystem.legionellaResponsibility !== "OUR_COMPANY"
      ) {
        if (performedBy !== eventSystem.legionellaResponsibility)
          throw new Error(
            "The person or company performing the work must match this tower's Legionella responsibility.",
          );
      } else if (performedBy !== "OUR_COMPANY") {
        throw new Error(
          "External attribution is only available for externally managed Legionella work.",
        );
      }
      let persistedDetails = {
        ...command.details,
        ...(fingerprint ? { submissionFingerprint: fingerprint } : {}),
      } as Record<string, unknown>;
      await assertNoCleaningHyperConflict(tx, {
        systemId,
        eventType: command.eventType,
        eventDate: command.eventDate,
      });
      await assertValidLabResultSample(tx, {
        systemId,
        eventType: command.eventType,
        eventDate: command.eventDate,
        sampleEventId: command.details.sampleEventId,
      });
      if (command.details.obligationId) {
        const obligationWhere = {
          id: command.details.obligationId,
          coolingTowerSystemId: systemId,
          status: {
            in: [
              ObligationStatus.PENDING,
              ObligationStatus.SCHEDULED,
              ObligationStatus.OVERDUE,
              ObligationStatus.MISSED,
            ],
          },
        };
        const [sample, inspection, maintenance, reporting] = await Promise.all([
          tx.sampleObligation.findFirst({
            where: obligationWhere,
            select: { id: true, triggerEventId: true },
          }),
          tx.inspectionObligation.findFirst({
            where: obligationWhere,
            select: { id: true, triggerEventId: true },
          }),
          tx.maintenanceObligation.findFirst({
            where: obligationWhere,
            select: { id: true, triggerEventId: true },
          }),
          tx.reportingObligation.findFirst({
            where: obligationWhere,
            select: {
              id: true,
              triggerEventId: true,
              obligationType: true,
            },
          }),
        ]);
        const selected = sample ?? inspection ?? maintenance ?? reporting;
        if (!selected)
          throw new Error(
            "The selected requirement is no longer open for this tower.",
          );
        if (
          command.details.triggeringEventId &&
          command.details.triggeringEventId !== selected.triggerEventId
        )
          throw new Error(
            "The selected requirement no longer matches its triggering record.",
          );
        if (
          (sample &&
            ![
              "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
              "BACTERIOLOGICAL_SAMPLE_COLLECTED",
            ].includes(command.eventType)) ||
          (inspection &&
            command.eventType !== "QUARTERLY_INSPECTION_COMPLETED") ||
          (maintenance &&
            ![
              "CLEANING_COMPLETED",
              "STARTUP_CLEANING_DISINFECTION",
              "SUMMERTIME_HYPERHALOGENATION",
            ].includes(command.eventType)) ||
          (reporting &&
            !(
              (reporting.obligationType.includes("CORRECTIVE_ACTION") &&
                command.eventType === "HIGH_LEGIONELLA_DISINFECTION") ||
              (reporting.obligationType === "LEVEL_4_FULL_REMEDIATION" &&
                command.eventType === "FULL_REMEDIATION") ||
              (reporting.obligationType ===
                "BIOLOGICAL_INDICATOR_RESIDUAL_MONITORING" &&
                command.eventType === "WEEKLY_BIOLOGICAL_INDICATOR_RESULT") ||
              command.eventType === "REPORT_SUBMITTED"
            ))
        )
          throw new Error(
            "The selected requirement does not match this compliance record type.",
          );
      }
      if (command.eventType === "REPORT_SUBMITTED") {
        const reportType = command.details.reportType as string;
        const reportingObligationId = command.details.reportingObligationId;
        if (!reportingObligationId)
          throw new Error("Choose the exact reporting requirement submitted.");
        let matchingObligation = await tx.reportingObligation.findFirst({
          where: {
            id: reportingObligationId,
            coolingTowerSystemId: systemId,
            obligationType: reportType,
            status: { in: ["PENDING", "SCHEDULED", "OVERDUE", "MISSED"] },
            OR: [
              { earliestDueDate: null },
              { earliestDueDate: { lte: asUtc(command.eventDate) } },
            ],
          },
          select: {
            id: true,
            triggerEventId: true,
            latestDueDate: true,
            triggerEvent: { select: { eventType: true, eventDate: true } },
          },
        });
        if (!matchingObligation && reportType === "NYS_ANNUAL_CERTIFICATION") {
          const annual = await missingAnnualReporting(
            tx,
            {
              organizationId: user.organizationId,
              systemIds: [systemId],
            },
            todayDateOnly(),
          );
          const candidate = annual
            .get(systemId)
            ?.find(
              (item) =>
                item.id === reportingObligationId &&
                item.obligationType === reportType &&
                item.earliestDueDate &&
                dateOnly(item.earliestDueDate) <= command.eventDate,
            );
          if (candidate) matchingObligation = candidate;
        }
        if (!matchingObligation)
          throw new Error(
            "That reporting requirement is not available for this tower.",
          );
        if (
          command.details.triggeringEventId &&
          command.details.triggeringEventId !==
            matchingObligation.triggerEventId
        )
          throw new Error(
            "That reporting requirement no longer matches its sample or triggering record.",
          );
        if (
          reportType === "PORTAL_SAMPLE_DATE" &&
          matchingObligation.triggerEvent.eventType !==
            "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED"
        )
          throw new Error(
            "NYC portal submissions must be linked to the exact Legionella sample being reported.",
          );
        persistedDetails = {
          ...persistedDetails,
          triggeringEventId: matchingObligation.triggerEventId,
          ...(reportType === "NYS_ANNUAL_CERTIFICATION" &&
          matchingObligation.latestDueDate
            ? {
                certificationYear: Number(
                  dateOnly(matchingObligation.latestDueDate).slice(0, 4),
                ),
              }
            : {}),
        };
      }
      const event = await tx.serviceEvent.create({
        data: {
          coolingTowerSystemId: systemId,
          eventType: command.eventType,
          eventDate: asUtc(command.eventDate),
          eventTimestamp: command.eventTimestamp,
          details: persistedDetails as Prisma.InputJsonObject,
          notes: command.notes,
          performedByResponsibility: performedBy,
          externalProviderName:
            command.details.externalProviderName ||
            eventSystem.legionellaVendorName,
          externalSource: command.details.externalSource,
          recordedById: user.id,
          submissionId,
        },
      });
      const projection = await rebuildSystemComplianceProjections(tx, systemId);
      const satisfiedObligations = await tx.sampleObligation.findMany({
        where: {
          coolingTowerSystemId: systemId,
          status: "COMPLETED",
          OR: [{ completedByEventId: event.id }, { triggerEventId: event.id }],
        },
        select: { id: true, obligationType: true },
      });
      await tx.auditLog.create({
        data: {
          entityType: "ServiceEvent",
          entityId: event.id,
          action: "CREATED",
          reason: `Recorded ${command.eventType.replaceAll("_", " ").toLowerCase()}`,
          changedById: user.id,
          newValue: {
            systemId,
            eventType: command.eventType,
            eventDate: command.eventDate,
            details: persistedDetails as Prisma.InputJsonObject,
            satisfiedObligationIds: satisfiedObligations.map((item) => item.id),
            generated: projection,
          },
        },
      });
      return { event, projection, satisfiedObligations };
    },
    { timeout: 15_000 },
  );
}
