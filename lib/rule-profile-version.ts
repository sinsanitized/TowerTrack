import { randomUUID } from "node:crypto";
import type { Prisma, RuleProfile } from "@prisma/client";
import type { ProjectionTransaction } from "@/lib/compliance-projection/context";
import { addDays, asUtc, dateOnly } from "@/lib/date";
import { lockSystemCompliance } from "@/lib/obligation-projections";
import { ruleSetVersion } from "@/lib/rule-profile";

type RuleDraft = Prisma.RuleDefinitionUncheckedCreateWithoutRuleProfileInput;

export async function createAssignedRuleProfileVersion(
  tx: ProjectionTransaction,
  source: { id: string; systems: { id: string }[] },
  input: {
    organizationId: string;
    actorId: string;
    reason: string;
    effectiveDate: string;
    timing?: Pick<
      Partial<RuleProfile>,
      "legionellaIntervalDays" | "internalTargetIntervalDays"
    >;
    ruleUpdate?: { id: string; data: Partial<RuleDraft> };
    newRule?: Omit<RuleDraft, "id">;
  },
) {
  const effectiveDate = asUtc(input.effectiveDate);
  const ids = source.systems.map(({ id }) => id).sort();
  for (const id of ids) await lockSystemCompliance(tx, id);

  const current = await tx.ruleProfile.findFirstOrThrow({
    where: {
      id: source.id,
      organizationId: input.organizationId,
      active: true,
    },
    include: {
      rules: true,
      systems: {
        select: {
          id: true,
          ruleAssignments: { where: { effectiveEndDate: null }, take: 1 },
        },
      },
    },
  });
  if (
    current.systems.length !== ids.length ||
    current.systems.some(({ id }) => !ids.includes(id))
  )
    throw new Error(
      "Profile assignments changed. Reload before creating a version.",
    );
  if (
    current.effectiveStartDate &&
    dateOnly(current.effectiveStartDate) > input.effectiveDate
  )
    throw new Error(
      "The new version cannot start before the existing version.",
    );
  const recordedWork = await tx.serviceEvent.findFirst({
    where: {
      coolingTowerSystemId: { in: ids },
      status: "ACTIVE",
      eventDate: { gte: effectiveDate },
    },
    select: { id: true },
  });
  if (recordedWork)
    throw new Error(
      "Work has already been recorded on or after this effective date. Start a later day's version before recording work for that date.",
    );

  const id = `${current.id.split("-v-")[0]}-v-${input.effectiveDate}-${randomUUID().slice(0, 8)}`;
  let changedRuleId: string | undefined;
  const rules: RuleDraft[] = current.rules.map((rule) => {
    const { id: oldId, ruleProfileId, createdAt, updatedAt, ...fields } = rule;
    void ruleProfileId;
    void createdAt;
    void updatedAt;
    const id = randomUUID();
    if (input.ruleUpdate?.id === oldId) {
      changedRuleId = id;
      return { ...fields, ...input.ruleUpdate.data, id };
    }
    return { ...fields, id };
  });
  if (input.newRule) {
    changedRuleId = randomUUID();
    rules.push({
      ...input.newRule,
      revision: input.newRule.revision ?? 1,
      id: changedRuleId,
    });
  }
  const archived = await tx.ruleProfile.updateMany({
    where: {
      id: current.id,
      organizationId: input.organizationId,
      active: true,
    },
    data: {
      active: false,
      effectiveEndDate:
        current.effectiveStartDate &&
        dateOnly(current.effectiveStartDate) === input.effectiveDate
          ? effectiveDate
          : asUtc(addDays(input.effectiveDate, -1)),
    },
  });
  if (archived.count !== 1)
    throw new Error("This profile has already changed. Reload and try again.");

  await tx.ruleProfile.create({
    data: {
      id,
      organizationId: input.organizationId,
      name: current.name,
      jurisdictionMode: current.jurisdictionMode,
      jurisdictionId: current.jurisdictionId,
      description: current.description,
      isDefault: current.isDefault,
      effectiveStartDate: effectiveDate,
      legionellaIntervalDays: current.legionellaIntervalDays,
      internalTargetIntervalDays: current.internalTargetIntervalDays,
      appliesToPartialOperation: current.appliesToPartialOperation,
      ...input.timing,
      rules: { create: rules },
    },
  });

  for (const tower of current.systems) {
    const active = tower.ruleAssignments[0];
    if (
      !active ||
      active.ruleProfileId !== current.id ||
      dateOnly(active.effectiveStartDate) > input.effectiveDate
    )
      throw new Error(
        "The tower's active assignment must be confirmed before revising the profile.",
      );
    const assignment = {
      ruleProfileId: id,
      changedById: input.actorId,
      reason: input.reason,
    };
    if (dateOnly(active.effectiveStartDate) === input.effectiveDate) {
      await tx.towerRuleAssignment.update({
        where: { id: active.id },
        data: assignment,
      });
    } else {
      await tx.towerRuleAssignment.update({
        where: { id: active.id },
        data: { effectiveEndDate: asUtc(addDays(input.effectiveDate, -1)) },
      });
      await tx.towerRuleAssignment.create({
        data: {
          ...assignment,
          coolingTowerSystemId: tower.id,
          configuration: active.configuration,
          effectiveStartDate: effectiveDate,
          requiresReview: active.requiresReview,
        },
      });
    }
    await tx.coolingTowerSystem.update({
      where: { id: tower.id },
      data: { ruleProfileId: id },
    });
  }

  await tx.auditLog.create({
    data: {
      entityType: "RuleProfile",
      entityId: id,
      action: "VERSION_CREATED",
      reason: input.reason,
      changedById: input.actorId,
      previousValue: {
        profileId: current.id,
        ruleSetVersion: ruleSetVersion(current),
      },
      newValue: {
        profileId: id,
        effectiveDate: input.effectiveDate,
        revisedRuleId: changedRuleId,
      },
    },
  });
  return { profileId: id, changedRuleId };
}
