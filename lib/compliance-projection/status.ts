import { asUtc, dateOnly } from "@/lib/date";
import { getComplianceStatus } from "@/lib/compliance-intelligence";
import type { ProjectionPriority } from "@/lib/obligation-engine";
import type {
  ProjectionSystem,
  ProjectionTransaction,
} from "@/lib/compliance-projection/context";

type OpenStatusInput = {
  latestDueDate: Date | null;
  priority: ProjectionPriority;
  reason: string;
};

function statusFromOpen(
  today: string,
  open: OpenStatusInput[],
  operating: boolean,
) {
  if (!operating)
    return {
      risk: "INACTIVE" as const,
      plainEnglishStatus: "Inactive",
      explanation: "Routine operating requirements are paused while shut down.",
    };
  const status = getComplianceStatus(
    open.map((item, index) => ({
      id: `projection-${index}`,
      type: "GENERATED_OBLIGATION",
      category: "REPORTING_ACTION" as const,
      earliest: null,
      targetStart: null,
      targetEnd: null,
      latest: item.latestDueDate ? dateOnly(item.latestDueDate) : null,
      priority: item.priority,
      status: "PENDING",
      reason: item.reason,
    })),
    today,
  );
  const risk = status.reason.startsWith("Overdue:")
    ? ("OVERDUE" as const)
    : status.health === "CRITICAL" || status.health === "AT_RISK"
      ? ("CRITICAL" as const)
      : status.health === "ATTENTION"
        ? ("WARNING" as const)
        : ("GOOD" as const);
  return {
    risk,
    plainEnglishStatus: status.label,
    explanation: status.reason,
  };
}

export async function finalizeProjectionStatus(
  tx: ProjectionTransaction,
  system: ProjectionSystem,
  today: string,
  operating: boolean,
  open: OpenStatusInput[],
) {
  const missedCounts = await Promise.all([
    tx.sampleObligation.count({
      where: { coolingTowerSystemId: system.id, status: "MISSED" },
    }),
    tx.inspectionObligation.count({
      where: { coolingTowerSystemId: system.id, status: "MISSED" },
    }),
    tx.reportingObligation.count({
      where: { coolingTowerSystemId: system.id, status: "MISSED" },
    }),
    tx.maintenanceObligation.count({
      where: { coolingTowerSystemId: system.id, status: "MISSED" },
    }),
  ]);
  const missedCount = missedCounts.reduce((total, count) => total + count, 0);
  const status = missedCount
    ? {
        risk: "OVERDUE" as const,
        plainEnglishStatus: "Compliance issue",
        explanation: `${missedCount} requirement${missedCount === 1 ? " was" : "s were"} missed. Later work cannot repair a passed compliance deadline.`,
      }
    : statusFromOpen(today, open, operating);

  await tx.complianceStatus.upsert({
    where: { coolingTowerSystemId: system.id },
    create: {
      coolingTowerSystemId: system.id,
      ...status,
      asOfDate: asUtc(today),
    },
    update: { ...status, asOfDate: asUtc(today) },
  });
  await tx.coolingTowerSystem.update({
    where: { id: system.id },
    data: {
      operatingStatus: operating ? "OPERATING" : "FULLY_SHUT_DOWN",
      actualStartupDate:
        system.serviceEvents
          .filter((item) => item.eventType === "STARTUP")
          .at(-1)?.eventDate ?? system.actualStartupDate,
      actualShutdownDate:
        system.serviceEvents
          .filter((item) => item.eventType === "SHUTDOWN")
          .at(-1)?.eventDate ?? system.actualShutdownDate,
    },
  });
  return status;
}
