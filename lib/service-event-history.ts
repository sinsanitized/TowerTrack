import type { Prisma } from "@prisma/client";
import { asUtc, dateOnly } from "@/lib/date";
import { db } from "@/lib/db";
import {
  lockLinkedCleaningVisit,
  updateLinkedCleaningEvidence,
} from "@/lib/cleaning-job-write";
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

function linkedVisitActivityId(details: unknown) {
  const value = eventDetailsObject(details).visitActivityId;
  return typeof value === "string" ? value : null;
}

async function findActiveEvent(eventId: string, organizationId: string) {
  return db.serviceEvent.findFirstOrThrow({
    where: {
      id: eventId,
      status: "ACTIVE",
      coolingTowerSystem: {
        building: { customer: { organizationId: organizationId } },
      },
    },
  });
}

export async function correctServiceEvent({
  user,
  eventId,
  reason,
  command,
}: {
  user: { id: string; organizationId: string };
  eventId: string;
  reason: string;
  command: ServiceEventCommand;
}) {
  const existing = await findActiveEvent(eventId, user.organizationId);
  const submittedDetails = Object.fromEntries(
    Object.entries(command.details).filter(([, value]) => value != null),
  );
  // The correction form edits the service facts, not who performed the work.
  const performer = {
    performedByResponsibility: existing.performedByResponsibility,
    externalProviderName: existing.externalProviderName,
    externalSource: existing.externalSource,
  };
  const details = {
    ...eventDetailsObject(existing.details),
    ...submittedDetails,
    ...performer,
  } as Prisma.InputJsonObject;
  const replacement = await db.$transaction(async (tx) => {
    const linkedCleaning = await lockLinkedCleaningVisit(
      tx,
      existing.id,
      user.organizationId,
    );
    await lockSystemCompliance(tx, existing.coolingTowerSystemId);
    if (linkedCleaning && command.eventType !== "CLEANING_COMPLETED")
      throw new Error(
        "A linked cleaning record must stay a cleaning. Void it before recording a different activity.",
      );

    await assertNoCleaningHyperConflict(tx, {
      systemId: existing.coolingTowerSystemId,
      eventType: command.eventType,
      eventDate: command.eventDate,
      excludeEventId: existing.id,
    });
    await assertValidLabResultSample(tx, {
      systemId: existing.coolingTowerSystemId,
      eventType: command.eventType,
      eventDate: command.eventDate,
      sampleEventId: command.details.sampleEventId,
      excludeResultEventId: existing.id,
    });
    const linkedResults =
      existing.eventType === "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED"
        ? await tx.serviceEvent.findMany({
            where: {
              coolingTowerSystemId: existing.coolingTowerSystemId,
              eventType: "LEGIONELLA_RESULT_RECEIVED",
              status: "ACTIVE",
            },
            select: { id: true, eventDate: true, details: true },
          })
        : [];
    const resultsForThisSample = linkedResults.filter(
      (result) =>
        eventDetailsObject(result.details).sampleEventId === existing.id,
    );
    if (
      resultsForThisSample.length &&
      command.eventType !== "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED"
    )
      throw new Error(
        "This sample has a linked lab result. Keep it as a sample or correct the lab result first.",
      );
    if (
      resultsForThisSample.some(
        (result) => command.eventDate > dateOnly(result.eventDate),
      )
    )
      throw new Error(
        "The corrected sample date cannot be after its linked result was received.",
      );
    const claimed = await tx.serviceEvent.updateMany({
      where: { id: existing.id, status: "ACTIVE" },
      data: { status: "CORRECTED" },
    });
    if (claimed.count !== 1)
      throw new Error(
        "This record has already been changed. Reload and try again.",
      );
    const next = await tx.serviceEvent.create({
      data: {
        coolingTowerSystemId: existing.coolingTowerSystemId,
        eventType: command.eventType,
        eventDate: asUtc(command.eventDate),
        eventTimestamp: command.eventTimestamp,
        details,
        notes: command.notes,
        ...performer,
        recordedById: user.id,
        correctedFromEventId: existing.id,
      },
    });
    for (const result of resultsForThisSample)
      await tx.serviceEvent.update({
        where: { id: result.id },
        data: {
          details: {
            ...eventDetailsObject(result.details),
            sampleEventId: next.id,
          },
        },
      });
    if (resultsForThisSample.length)
      await tx.auditLog.createMany({
        data: resultsForThisSample.map((result) => ({
          entityType: "ServiceEvent",
          entityId: result.id,
          action: "RELINKED_TO_CORRECTED_SAMPLE",
          reason: reason,
          changedById: user.id,
          previousValue: { sampleEventId: existing.id },
          newValue: { sampleEventId: next.id },
        })),
      });
    const visitActivityId = linkedVisitActivityId(existing.details);
    if (visitActivityId)
      await tx.visitActivity.updateMany({
        where: {
          id: visitActivityId,
          coolingTowerSystemId: existing.coolingTowerSystemId,
        },
        data: {
          performedDate: asUtc(command.eventDate),
          dateSource: "CORRECTION",
        },
      });
    if (linkedCleaning)
      await updateLinkedCleaningEvidence(tx, linkedCleaning, next);
    const projection = await rebuildSystemComplianceProjections(
      tx,
      existing.coolingTowerSystemId,
    );
    await tx.auditLog.create({
      data: {
        entityType: "ServiceEvent",
        entityId: existing.id,
        action: "CORRECTED",
        previousValue: {
          eventType: existing.eventType,
          eventDate: dateOnly(existing.eventDate),
          eventTimestamp: existing.eventTimestamp?.toISOString() ?? null,
          details: existing.details,
          notes: existing.notes,
          ...performer,
        },
        newValue: {
          eventType: command.eventType,
          eventDate: command.eventDate,
          eventTimestamp: command.eventTimestamp?.toISOString() ?? null,
          details,
          notes: command.notes,
          ...performer,
          replacementEventId: next.id,
          generated: projection,
        },
        reason: reason,
        changedById: user.id,
        relatedReplacementId: next.id,
      },
    });
    return next;
  });
  return {
    replacementId: replacement.id,
    systemId: existing.coolingTowerSystemId,
  };
}

export async function voidServiceEvent({
  user,
  eventId,
  reason,
}: {
  user: { id: string; organizationId: string };
  eventId: string;
  reason: string;
}) {
  const existing = await findActiveEvent(eventId, user.organizationId);
  await db.$transaction(async (tx) => {
    const linkedCleaning = await lockLinkedCleaningVisit(
      tx,
      existing.id,
      user.organizationId,
    );
    await lockSystemCompliance(tx, existing.coolingTowerSystemId);
    if (existing.eventType === "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED") {
      const activeResults = await tx.serviceEvent.findMany({
        where: {
          coolingTowerSystemId: existing.coolingTowerSystemId,
          eventType: "LEGIONELLA_RESULT_RECEIVED",
          status: "ACTIVE",
        },
        select: { details: true },
      });
      if (
        activeResults.some(
          (result) =>
            eventDetailsObject(result.details).sampleEventId === existing.id,
        )
      )
        throw new Error(
          "This sample has a linked lab result. Void or correct the lab result before voiding the sample.",
        );
    }
    const claimed = await tx.serviceEvent.updateMany({
      where: { id: existing.id, status: "ACTIVE" },
      data: { status: "VOIDED" },
    });
    if (claimed.count !== 1)
      throw new Error(
        "This record has already been changed. Reload and try again.",
      );
    const visitActivityId = linkedVisitActivityId(existing.details);
    if (visitActivityId)
      await tx.visitActivity.updateMany({
        where: {
          id: visitActivityId,
          coolingTowerSystemId: existing.coolingTowerSystemId,
          status: "COMPLETED",
        },
        data: { status: "VOIDED", dateSource: "CORRECTION" },
      });
    if (linkedCleaning)
      await updateLinkedCleaningEvidence(tx, linkedCleaning, null);
    const projection = await rebuildSystemComplianceProjections(
      tx,
      existing.coolingTowerSystemId,
    );
    await tx.auditLog.create({
      data: {
        entityType: "ServiceEvent",
        entityId: existing.id,
        action: "VOIDED",
        previousValue: {
          eventType: existing.eventType,
          eventDate: dateOnly(existing.eventDate),
          status: existing.status,
        },
        newValue: { status: "VOIDED", generated: projection },
        reason: reason,
        changedById: user.id,
      },
    });
  });
  return { systemId: existing.coolingTowerSystemId };
}
