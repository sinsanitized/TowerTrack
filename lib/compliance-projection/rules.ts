import { dateOnly } from "@/lib/date";
import {
  compileTowerRuleConfig,
  composeTowerRuleProfiles,
  resolveTowerRuleProfiles,
  type TowerRuleConfiguration,
} from "@/lib/rule-profile";
import type {
  ProjectionSystem,
  SharedRuleProfile,
} from "@/lib/compliance-projection/context";

export function createRuleConfigResolver(
  system: ProjectionSystem,
  baseProfiles: SharedRuleProfile[],
) {
  const assignmentForDate = (date: string) =>
    [...system.ruleAssignments]
      .reverse()
      .find(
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
