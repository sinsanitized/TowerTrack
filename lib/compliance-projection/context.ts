import type { Prisma } from "@prisma/client";

export type ProjectionTransaction = Prisma.TransactionClient;

export const projectionSystemInclude = {
  ruleProfile: { include: { rules: true } },
  building: { include: { customer: { select: { organizationId: true } } } },
  ruleAssignments: {
    include: { ruleProfile: { include: { rules: true } } },
    orderBy: { effectiveStartDate: "asc" as const },
  },
  serviceEvents: {
    where: { status: "ACTIVE" as const },
    orderBy: [{ eventDate: "asc" as const }, { createdAt: "asc" as const }],
  },
} satisfies Prisma.CoolingTowerSystemInclude;

export type ProjectionSystem = Prisma.CoolingTowerSystemGetPayload<{
  include: typeof projectionSystemInclude;
}>;

export type SharedRuleProfile = Prisma.RuleProfileGetPayload<{
  include: { rules: true };
}>;

export type ObligationCategory =
  "SAMPLE" | "INSPECTION" | "MAINTENANCE" | "REPORTING_ACTION";
