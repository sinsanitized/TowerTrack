import { addDays, dateOnly } from "@/lib/date";
import type { TowerRuleConfig } from "@/lib/obligation-engine";
import {
  compileTowerRuleConfig,
  composeTowerRuleProfiles,
  resolveTowerRuleProfiles,
  RuleConfigurationError,
  type TowerRuleConfiguration,
} from "@/lib/rule-profile";
import type {
  ProjectionSystem,
  SharedRuleProfile,
} from "@/lib/compliance-projection/context";

type RuleConfigSystem = Pick<
  ProjectionSystem,
  | "ruleAssignments"
  | "ruleConfiguration"
  | "ruleProfile"
  | "building"
  | "monthlyTargetStartDay"
  | "monthlyTargetEndDay"
  | "operatingStatus"
>;

export const sharedRuleProfilesForReplay = {
  where: {
    organizationId: null,
    jurisdictionMode: {
      in: ["NYC_CHAPTER_8_2026_PLUS_NYS_PART_4", "NYS_PART_4_ONLY"],
    },
  },
  include: { rules: true },
  orderBy: { effectiveStartDate: "desc" },
} satisfies import("@prisma/client").Prisma.RuleProfileFindManyArgs;

export function createRuleConfigResolver(
  system: RuleConfigSystem,
  baseProfiles: SharedRuleProfile[],
) {
  const newestAssignments = [...system.ruleAssignments].sort(
    (a, b) => b.effectiveStartDate.getTime() - a.effectiveStartDate.getTime(),
  );
  const assignmentForDate = (date: string) =>
    newestAssignments.find(
      (assignment) =>
        dateOnly(assignment.effectiveStartDate) <= date &&
        (!assignment.effectiveEndDate ||
          dateOnly(assignment.effectiveEndDate) >= date),
    );

  return (date: string, operating: boolean) => {
    const assignment = assignmentForDate(date);
    const configuration = (assignment?.configuration ??
      system.ruleConfiguration) as TowerRuleConfiguration;
    const assignedProfile = assignment?.ruleProfile ?? system.ruleProfile;
    const datedBaseProfiles = baseProfiles.filter(
      (profile) =>
        (!profile.effectiveStartDate ||
          dateOnly(profile.effectiveStartDate) <= date) &&
        (!profile.effectiveEndDate ||
          dateOnly(profile.effectiveEndDate) >= date),
    );
    const availableProfiles = resolveTowerRuleProfiles({
      configuration,
      sharedProfiles: datedBaseProfiles,
      assignedProfile,
      hasExplicitAssignment: Boolean(assignment),
      organizationId: system.building.customer.organizationId,
    });
    const composed = composeTowerRuleProfiles(
      configuration,
      availableProfiles,
      assignedProfile.id,
    );
    return compileTowerRuleConfig(composed, {
      operating,
      monthlyTargetStartDay: system.monthlyTargetStartDay,
      monthlyTargetEndDay: system.monthlyTargetEndDay,
    });
  };
}

export type RulePreviewPeriod = {
  start: string;
  config: TowerRuleConfig | null;
};

export const missingRulesForDateMessage =
  "No complete compliance rules are configured for this date. Ask an administrator to review the tower's rule history before saving.";

export function rulePreviewPeriods(
  system: RuleConfigSystem,
  profiles: SharedRuleProfile[],
): RulePreviewPeriod[] {
  const resolve = createRuleConfigResolver(system, profiles);
  const starts = new Set(["0001-01-01"]);
  for (const item of [...profiles, ...system.ruleAssignments]) {
    if (item.effectiveStartDate) starts.add(dateOnly(item.effectiveStartDate));
    if (item.effectiveEndDate)
      starts.add(addDays(dateOnly(item.effectiveEndDate), 1));
  }
  const operating = !["FULLY_SHUT_DOWN", "SEASONALLY_INACTIVE"].includes(
    system.operatingStatus,
  );
  return [...starts].sort().map((start) => {
    try {
      return { start, config: resolve(start, operating) };
    } catch (error) {
      if (!(error instanceof RuleConfigurationError)) throw error;
      return { start, config: null };
    }
  });
}

export function ruleConfigForPreviewDate(
  periods: readonly RulePreviewPeriod[],
  date: string,
) {
  return periods.findLast((period) => period.start <= date)?.config ?? null;
}
