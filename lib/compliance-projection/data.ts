import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { asUtc } from "@/lib/date";
import {
  obligationPriorityForDate,
  type ProjectedObligation,
} from "@/lib/obligation-engine";
import type { ObligationCategory } from "@/lib/compliance-projection/context";

export function projectionObligationId(
  category: ObligationCategory,
  triggerEventId: string,
  obligationType: string,
) {
  const digest = createHash("sha256")
    .update(`${category}:${triggerEventId}:${obligationType}`)
    .digest("hex")
    .slice(0, 24);
  return `obl_${digest}`;
}

function objectDetails(details: Prisma.JsonValue | null) {
  return details && !Array.isArray(details) && typeof details === "object"
    ? details
    : null;
}

export function detailNumber(details: Prisma.JsonValue | null, key: string) {
  const value = objectDetails(details)?.[key];
  return typeof value === "number" ? value : null;
}

export function detailBoolean(details: Prisma.JsonValue | null, key: string) {
  const value = objectDetails(details)?.[key];
  return typeof value === "boolean" ? value : null;
}

export function detailString(details: Prisma.JsonValue | null, key: string) {
  const value = objectDetails(details)?.[key];
  return typeof value === "string" ? value : null;
}

export function obligationData(
  obligation: ProjectedObligation,
  systemId: string,
  today: string,
  category: ObligationCategory,
  previouslyMissedIds: ReadonlySet<string> = new Set(),
) {
  const id = projectionObligationId(
    category,
    obligation.triggerEventId,
    obligation.identityKey ?? obligation.obligationType,
  );
  return {
    id,
    coolingTowerSystemId: systemId,
    triggerEventId: obligation.triggerEventId,
    earliestDueDate: obligation.earliestDueDate
      ? asUtc(obligation.earliestDueDate)
      : null,
    targetStartDate: obligation.targetStartDate
      ? asUtc(obligation.targetStartDate)
      : null,
    targetEndDate: obligation.targetEndDate
      ? asUtc(obligation.targetEndDate)
      : null,
    latestDueDate: obligation.latestDueDate
      ? asUtc(obligation.latestDueDate)
      : null,
    status: previouslyMissedIds.has(id)
      ? ("MISSED" as const)
      : obligation.latestDueDate && obligation.latestDueDate < today
        ? ("OVERDUE" as const)
        : ("PENDING" as const),
    priority: obligationPriorityForDate({
      today,
      latestDueDate: obligation.latestDueDate,
      current: obligation.priority,
    }),
    reason: obligation.reason,
    ruleSetVersion: obligation.ruleSetVersion,
    sourceCitation: obligation.sourceCitation,
  };
}
