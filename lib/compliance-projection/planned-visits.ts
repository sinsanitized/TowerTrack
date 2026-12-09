import { dateOnly } from "@/lib/date";
import { annualCleaningProgress } from "@/lib/obligation-engine";
import type {
  ObligationCategory,
  ProjectionSystem,
  ProjectionTransaction,
} from "@/lib/compliance-projection/context";

type OpenObligation = {
  id: string;
  obligationType?: string;
  earliestDueDate: Date | null;
  latestDueDate: Date | null;
};

type OpenProjectionRows = {
  sample: Array<OpenObligation & { obligationType: string }>;
  inspection: OpenObligation[];
  reporting: Array<OpenObligation & { obligationType: string }>;
  maintenance: Array<OpenObligation & { obligationType: string }>;
};

const sampleActivityTypes = new Set([
  "ROUTINE_LEGIONELLA_SAMPLE",
  "STARTUP_LEGIONELLA_SAMPLE",
  "POST_HYPERHALOGENATION_SAMPLE",
  "CORRECTIVE_RETEST",
  "EMERGENCY_SAMPLE",
]);

function activityMatches(
  activityType: string,
  category: ObligationCategory,
  type: string,
) {
  if (category === "SAMPLE") {
    if (type === "ROUTINE_BACTERIOLOGICAL_SAMPLE")
      return activityType === "ROUTINE_BACTERIOLOGICAL_SAMPLE";
    return sampleActivityTypes.has(activityType);
  }
  if (category === "INSPECTION")
    return activityType === "COMPLIANCE_INSPECTION";
  if (category === "MAINTENANCE")
    return type === "STARTUP_CLEANING_DISINFECTION"
      ? activityType === "STARTUP_CLEANING"
      : activityType === "ROUTINE_CLEANING";
  if (type === "SUMMERTIME_HYPERHALOGENATION_DUE")
    return activityType === "SUMMERTIME_HYPERHALOGENATION";
  if (type === "LEVEL_4_FULL_REMEDIATION")
    return activityType === "FULL_REMEDIATION";
  if (type.includes("CORRECTIVE_ACTION"))
    return ["CORRECTIVE_DISINFECTION", "FULL_REMEDIATION"].includes(
      activityType,
    );
  return false;
}

export async function reconcilePlannedVisits(
  tx: ProjectionTransaction,
  system: ProjectionSystem,
  rows: OpenProjectionRows,
) {
  const plannedActivities = await tx.visitActivity.findMany({
    where: {
      coolingTowerSystemId: system.id,
      status: "PLANNED",
      visit: {
        status: { in: ["DRAFT", "PLANNED", "CONFIRMED", "IN_PROGRESS"] },
      },
    },
    include: { visit: true },
  });

  for (const activity of plannedActivities) {
    const scheduledDate = dateOnly(activity.scheduledDate);
    const existingDetails =
      activity.details &&
      typeof activity.details === "object" &&
      !Array.isArray(activity.details)
        ? activity.details
        : {};
    if (activity.activityType === "ROUTINE_CLEANING") {
      const scheduledYear = Number(scheduledDate.slice(0, 4));
      const cleaningProgress = annualCleaningProgress(
        system.serviceEvents
          .filter((event) =>
            [
              "CLEANING_COMPLETED",
              "STARTUP_CLEANING_DISINFECTION",
              "FULL_REMEDIATION",
            ].includes(event.eventType),
          )
          .map((event) => dateOnly(event.eventDate)),
        scheduledYear,
      );
      await tx.visitActivity.update({
        where: { id: activity.id },
        data: {
          details: {
            ...existingDetails,
            schedulingWarning:
              cleaningProgress.remaining > 0
                ? null
                : `The ${scheduledYear} twice-yearly cleaning requirement is already complete. This visit may still be useful maintenance, but it is not needed for that annual minimum.`,
          },
        },
      });
      continue;
    }

    const matches = [
      ...rows.sample.map((item) => ({ ...item, category: "SAMPLE" as const })),
      ...rows.inspection.map((item) => ({
        ...item,
        category: "INSPECTION" as const,
        obligationType: "QUARTERLY_COMPLIANCE_INSPECTION",
      })),
      ...rows.reporting.map((item) => ({
        ...item,
        category: "REPORTING_ACTION" as const,
      })),
      ...rows.maintenance.map((item) => ({
        ...item,
        category: "MAINTENANCE" as const,
      })),
    ].filter(
      (item) =>
        activityMatches(
          activity.activityType,
          item.category,
          item.obligationType,
        ) &&
        (!item.earliestDueDate ||
          dateOnly(item.earliestDueDate) <= scheduledDate) &&
        (!item.latestDueDate || dateOnly(item.latestDueDate) >= scheduledDate),
    );
    if (!matches.length) {
      await tx.visitActivity.update({
        where: { id: activity.id },
        data: {
          details: {
            ...existingDetails,
            obligationIds: [],
            schedulingWarning: `The planned date ${scheduledDate} is outside every current generated window after compliance was recalculated. Reschedule before relying on this visit.`,
          },
        },
      });
      continue;
    }

    const ids = matches.map((item) => item.id);
    await tx.visitActivity.update({
      where: { id: activity.id },
      data: {
        details: {
          ...existingDetails,
          obligationIds: ids,
          schedulingWarning: null,
        },
      },
    });
    await Promise.all([
      tx.sampleObligation.updateMany({
        where: { id: { in: ids } },
        data: { status: "SCHEDULED" },
      }),
      tx.inspectionObligation.updateMany({
        where: { id: { in: ids } },
        data: { status: "SCHEDULED" },
      }),
      tx.reportingObligation.updateMany({
        where: { id: { in: ids } },
        data: { status: "SCHEDULED" },
      }),
      tx.maintenanceObligation.updateMany({
        where: { id: { in: ids } },
        data: { status: "SCHEDULED" },
      }),
    ]);
  }
}
