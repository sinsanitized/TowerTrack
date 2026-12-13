import type { Prisma } from "@prisma/client";
import {
  completedEventsConflictOnSameDate,
  isAnnualCleaningActivity,
} from "@/lib/activity-compatibility";
import { asUtc, dateOnly } from "@/lib/date";

export function eventDetailsObject(details: unknown): Record<string, unknown> {
  return details && typeof details === "object" && !Array.isArray(details)
    ? (details as Record<string, unknown>)
    : {};
}

export async function assertNoCleaningHyperConflict(
  tx: Prisma.TransactionClient,
  input: {
    systemId: string;
    eventType: string;
    eventDate: string;
    excludeEventId?: string;
  },
) {
  if (
    ![
      "CLEANING_COMPLETED",
      "STARTUP_CLEANING_DISINFECTION",
      "SUMMERTIME_HYPERHALOGENATION",
    ].includes(input.eventType)
  )
    return;
  const sameDateEvents = await tx.serviceEvent.findMany({
    where: {
      coolingTowerSystemId: input.systemId,
      status: "ACTIVE",
      eventDate: asUtc(input.eventDate),
      ...(input.excludeEventId ? { id: { not: input.excludeEventId } } : {}),
      eventType: {
        in: [
          "CLEANING_COMPLETED",
          "STARTUP_CLEANING_DISINFECTION",
          "SUMMERTIME_HYPERHALOGENATION",
        ],
      },
    },
    select: { eventType: true },
  });
  if (
    sameDateEvents.some((event) =>
      completedEventsConflictOnSameDate(input.eventType, event.eventType),
    )
  )
    throw new Error(
      "Annual cleaning and summertime hyperhalogenation cannot be recorded on the same date.",
    );

  const plannedActivities = await tx.visitActivity.findMany({
    where: {
      coolingTowerSystemId: input.systemId,
      status: "PLANNED",
      visit: { status: { in: ["PLANNED", "CONFIRMED", "IN_PROGRESS"] } },
      activityType: {
        in: ["ROUTINE_CLEANING", "SUMMERTIME_HYPERHALOGENATION"],
      },
    },
    select: { activityType: true, scheduledDate: true, details: true },
  });
  const plannedConflict = plannedActivities.some((activity) => {
    const details = eventDetailsObject(activity.details);
    const chemicalAddDate =
      typeof details.chemicalAddDate === "string"
        ? details.chemicalAddDate
        : null;
    const sharesDate =
      dateOnly(activity.scheduledDate) === input.eventDate ||
      chemicalAddDate === input.eventDate;
    if (!sharesDate) return false;
    const plannedEventType = isAnnualCleaningActivity(activity.activityType)
      ? "CLEANING_COMPLETED"
      : "SUMMERTIME_HYPERHALOGENATION";
    return completedEventsConflictOnSameDate(input.eventType, plannedEventType);
  });
  if (plannedConflict)
    throw new Error(
      "That date conflicts with an active cleaning or summertime hyperhalogenation plan.",
    );
}

export async function assertValidLabResultSample(
  tx: Prisma.TransactionClient,
  input: {
    systemId: string;
    eventType: string;
    eventDate: string;
    sampleEventId: string | null;
    excludeResultEventId?: string;
  },
) {
  if (input.eventType !== "LEGIONELLA_RESULT_RECEIVED") return;
  if (!input.sampleEventId)
    throw new Error("Choose the recorded sample that produced this result.");
  const sample = await tx.serviceEvent.findFirst({
    where: {
      id: input.sampleEventId,
      coolingTowerSystemId: input.systemId,
      eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
      status: "ACTIVE",
    },
    select: { id: true, eventDate: true },
  });
  if (!sample)
    throw new Error(
      "The selected sample is not an active sample for this tower.",
    );
  if (dateOnly(sample.eventDate) > input.eventDate)
    throw new Error(
      "A laboratory result cannot be received before its sample was collected.",
    );
  const activeResults = await tx.serviceEvent.findMany({
    where: {
      coolingTowerSystemId: input.systemId,
      eventType: "LEGIONELLA_RESULT_RECEIVED",
      status: "ACTIVE",
      ...(input.excludeResultEventId
        ? { id: { not: input.excludeResultEventId } }
        : {}),
    },
    select: { details: true },
  });
  if (
    activeResults.some(
      (result) =>
        eventDetailsObject(result.details).sampleEventId ===
        input.sampleEventId,
    )
  )
    throw new Error("That sample already has an active laboratory result.");
}
