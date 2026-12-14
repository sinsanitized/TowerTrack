"use server";

import { ActivityStatus, UserRole, VisitStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { asUtc, dateOnly, todayDateOnly } from "@/lib/date";
import { db } from "@/lib/db";
import { lockCleaningJob } from "@/lib/cleaning-job-write";
import { cleaningGapMessage, shiftCleaningDate } from "@/lib/cleaning-schedule";
import {
  lockSystemCompliance,
  rebuildSystemComplianceProjections,
} from "@/lib/obligation-projections";

import { safeReturnPath, withWorkflowParams } from "@/lib/workflow-context";

function calendarReturn(
  formData: FormData,
  jobId: string,
  notice?: string,
  status: Record<string, string> = {},
) {
  const requested = safeReturnPath(formData.get("returnTo"));
  const calendarPath =
    requested?.split(/[?#]/)[0] === "/calendar" ? requested : "/calendar";
  return withWorkflowParams(calendarPath, {
    job: jobId,
    workflowNotice: notice ?? null,
    ...status,
  });
}

const schedulingRoles = [
  UserRole.ADMIN,
  UserRole.OPERATIONS_MANAGER,
  UserRole.SCHEDULER,
];

const createSchema = z.object({
  buildingId: z.string().min(1),
  scopeMode: z.enum(["ALL_TOWERS", "SELECTED_TOWERS"]),
  towerIds: z.array(z.string().min(1)).min(1),
  addDate: z.string().date(),
  cleaningDate: z.string().date(),
  assignedTechnicianId: z.string().optional(),
  notes: z.string().trim().max(2000).optional(),
});

function scheduleRefresh(jobId?: string) {
  revalidatePath("/");
  revalidatePath("/calendar");
  if (jobId) revalidatePath(`/calendar/jobs/${jobId}`);
}

export async function createCleaningJobAction(formData: FormData) {
  const user = await requireRole(schedulingRoles);
  const parsed = createSchema.parse({
    buildingId: formData.get("buildingId"),
    scopeMode: formData.get("scopeMode"),
    towerIds: formData.getAll("towerIds"),
    addDate: formData.get("addDate"),
    cleaningDate: formData.get("cleaningDate"),
    assignedTechnicianId:
      String(formData.get("assignedTechnicianId") || "") || undefined,
    notes: String(formData.get("notes") || "") || undefined,
  });

  const building = await db.building.findFirstOrThrow({
    where: {
      id: parsed.buildingId,
      active: true,
      deletedAt: null,
      customer: { organizationId: user.organizationId },
    },
    include: {
      systems: {
        where: { active: true, deletedAt: null },
        select: {
          id: true,
          systemName: true,
          ruleProfileId: true,
        },
      },
    },
  });
  const requested = new Set(parsed.towerIds);
  const towers = building.systems.filter((tower) => requested.has(tower.id));
  if (towers.length !== requested.size)
    throw new Error("Every selected tower must belong to this building.");
  if (
    parsed.scopeMode === "ALL_TOWERS" &&
    towers.length !== building.systems.length
  )
    throw new Error(
      "All active towers must be selected for an all-towers job.",
    );

  const technicianId = parsed.assignedTechnicianId || null;
  if (technicianId) {
    await db.user.findFirstOrThrow({
      where: {
        id: technicianId,
        organizationId: user.organizationId,
        active: true,
        role: { in: [UserRole.TECHNICIAN, UserRole.OPERATIONS_MANAGER] },
      },
    });
  }

  const job = await db.$transaction(async (tx) => {
    for (const towerId of [...requested].sort())
      await lockSystemCompliance(tx, towerId);
    const addVisit = await tx.visit.create({
      data: {
        buildingId: building.id,
        scheduledDate: asUtc(parsed.addDate),
        assignedTechnicianId: technicianId,
        estimatedMinutes: building.defaultVisitMinutes,
        notes: parsed.notes || null,
        createdById: user.id,
        activities: {
          create: towers.map((tower) => ({
            coolingTowerSystemId: tower.id,
            activityType: "OTHER",
            scheduledDate: asUtc(parsed.addDate),
            ruleProfileId: tower.ruleProfileId,
            sourceAuthority: "COMPANY_POLICY",
            details: { cleaningPhase: "ADD" },
          })),
        },
      },
    });
    const cleaningVisit = await tx.visit.create({
      data: {
        buildingId: building.id,
        scheduledDate: asUtc(parsed.cleaningDate),
        assignedTechnicianId: technicianId,
        estimatedMinutes: building.defaultVisitMinutes,
        notes: parsed.notes || null,
        createdById: user.id,
        activities: {
          create: towers.map((tower) => ({
            coolingTowerSystemId: tower.id,
            activityType: "ROUTINE_CLEANING",
            scheduledDate: asUtc(parsed.cleaningDate),
            qualifiesForCleaning: true,
            ruleProfileId: tower.ruleProfileId,
            sourceAuthority: "COMPANY_POLICY",
            details: { cleaningPhase: "CLEAN" },
          })),
        },
      },
    });
    const created = await tx.cleaningJob.create({
      data: {
        buildingId: building.id,
        addVisitId: addVisit.id,
        cleaningVisitId: cleaningVisit.id,
        scopeMode: parsed.scopeMode,
        notes: parsed.notes || null,
        createdById: user.id,
        towers: {
          create: towers.map((tower) => ({
            coolingTowerSystemId: tower.id,
            systemNameSnapshot: tower.systemName,
          })),
        },
      },
    });
    await tx.auditLog.create({
      data: {
        entityType: "CleaningJob",
        entityId: created.id,
        action: "CREATED",
        reason: "Scheduled linked chemical-add and cleaning visits",
        changedById: user.id,
        newValue: {
          buildingId: building.id,
          towerIds: towers.map((tower) => tower.id),
          scopeMode: parsed.scopeMode,
          addDate: parsed.addDate,
          cleaningDate: parsed.cleaningDate,
          timingReview: cleaningGapMessage(parsed.addDate, parsed.cleaningDate),
          assignedTechnicianId: technicianId,
        },
      },
    });
    return created;
  });
  scheduleRefresh(job.id);
  redirect(
    calendarReturn(formData, job.id, "Cleaning job scheduled.", { saved: "1" }),
  );
}

export async function updateCleaningJobAction(formData: FormData) {
  const user = await requireRole(schedulingRoles);
  const parsed = z
    .object({
      jobId: z.string().min(1),
      addDate: z.string().date(),
      cleaningDate: z.string().date(),
      shiftCleaning: z.enum(["yes", "no"]).default("no"),
      assignedTechnicianId: z.string().optional(),
      notes: z.string().trim().max(2000).optional(),
    })
    .parse({
      ...Object.fromEntries(formData),
      assignedTechnicianId:
        String(formData.get("assignedTechnicianId") || "") || undefined,
      notes: String(formData.get("notes") || "") || undefined,
    });
  await db.$transaction(async (tx) => {
    const job = await lockCleaningJob(tx, parsed.jobId, user.organizationId);
    let cleaningDate = parsed.cleaningDate;
    if (
      parsed.shiftCleaning === "yes" &&
      parsed.addDate !== dateOnly(job.addVisit.scheduledDate)
    )
      cleaningDate = shiftCleaningDate(
        dateOnly(job.addVisit.scheduledDate),
        parsed.addDate,
        dateOnly(job.cleaningVisit.scheduledDate),
      );
    const technicianId = parsed.assignedTechnicianId || null;
    if (technicianId)
      await tx.user.findFirstOrThrow({
        where: {
          id: technicianId,
          organizationId: user.organizationId,
          active: true,
          role: { in: [UserRole.TECHNICIAN, UserRole.OPERATIONS_MANAGER] },
        },
      });
    await tx.visit.update({
      where: { id: job.addVisitId },
      data: {
        scheduledDate: asUtc(parsed.addDate),
        assignedTechnicianId: technicianId,
        notes: parsed.notes || null,
        activities: {
          updateMany: {
            where: {},
            data: { scheduledDate: asUtc(parsed.addDate) },
          },
        },
      },
    });
    await tx.visit.update({
      where: { id: job.cleaningVisitId },
      data: {
        scheduledDate: asUtc(cleaningDate),
        assignedTechnicianId: technicianId,
        notes: parsed.notes || null,
        activities: {
          updateMany: {
            where: {},
            data: { scheduledDate: asUtc(cleaningDate) },
          },
        },
      },
    });
    await tx.cleaningJob.update({
      where: { id: job.id },
      data: { notes: parsed.notes || null },
    });
    await tx.auditLog.create({
      data: {
        entityType: "CleaningJob",
        entityId: job.id,
        action: "RESCHEDULED",
        reason: "Updated linked cleaning-job schedule",
        changedById: user.id,
        previousValue: {
          addDate: dateOnly(job.addVisit.scheduledDate),
          cleaningDate: dateOnly(job.cleaningVisit.scheduledDate),
        },
        newValue: {
          addDate: parsed.addDate,
          cleaningDate,
          shiftedTogether: parsed.shiftCleaning === "yes",
          timingReview: cleaningGapMessage(parsed.addDate, cleaningDate),
        },
      },
    });
  });
  scheduleRefresh(parsed.jobId);
  redirect(
    calendarReturn(formData, parsed.jobId, "Schedule updated.", {
      updated: "1",
    }),
  );
}

export async function completeAddVisitAction(formData: FormData) {
  const user = await requireRole([
    UserRole.ADMIN,
    UserRole.OPERATIONS_MANAGER,
    UserRole.SCHEDULER,
    UserRole.TECHNICIAN,
  ]);
  const parsed = z
    .object({
      jobId: z.string().min(1),
      completionDate: z.string().date(),
    })
    .parse(Object.fromEntries(formData));
  if (parsed.completionDate > todayDateOnly())
    throw new Error(
      "Actual chemical addition cannot be recorded in the future.",
    );
  const saved = await db.$transaction(async (tx) => {
    const job = await lockCleaningJob(tx, parsed.jobId, user.organizationId);
    if (job.addVisit.status === VisitStatus.COMPLETED) {
      if (
        !job.addVisit.performedDate ||
        dateOnly(job.addVisit.performedDate) !== parsed.completionDate
      )
        throw new Error(
          "This chemical addition already has a different completion date. Review the saved visit.",
        );
      return false;
    }
    if (job.addVisit.status === VisitStatus.CANCELLED || job.addVisit.deletedAt)
      throw new Error("A cancelled chemical addition cannot be recorded.");
    await tx.visit.update({
      where: { id: job.addVisitId },
      data: {
        status: VisitStatus.COMPLETED,
        performedDate: asUtc(parsed.completionDate),
        activities: {
          updateMany: {
            where: { status: ActivityStatus.PLANNED },
            data: {
              status: ActivityStatus.COMPLETED,
              performedDate: asUtc(parsed.completionDate),
            },
          },
        },
      },
    });
    await tx.auditLog.create({
      data: {
        entityType: "CleaningJob",
        entityId: job.id,
        action: "ADD_VISIT_COMPLETED",
        reason: "Chemical-add field visit completed",
        changedById: user.id,
        newValue: { performedDate: parsed.completionDate },
      },
    });
    return true;
  });
  scheduleRefresh(parsed.jobId);
  redirect(
    calendarReturn(
      formData,
      parsed.jobId,
      saved ? "Chemical addition saved." : undefined,
    ),
  );
}

export async function completeCleaningTowersAction(formData: FormData) {
  const user = await requireRole([
    UserRole.ADMIN,
    UserRole.OPERATIONS_MANAGER,
    UserRole.SCHEDULER,
    UserRole.TECHNICIAN,
  ]);
  const parsed = z
    .object({
      jobId: z.string().min(1),
      systemIds: z.array(z.string().min(1)).min(1),
      completionDate: z.string().date(),
    })
    .parse({
      jobId: formData.get("jobId"),
      systemIds: formData.getAll("systemIds"),
      completionDate: formData.get("completionDate"),
    });
  if (parsed.completionDate > todayDateOnly())
    throw new Error("Actual cleaning cannot be recorded in the future.");

  await recordCleaningTowers(user, parsed);

  scheduleRefresh(parsed.jobId);
  for (const systemId of parsed.systemIds)
    revalidatePath(`/systems/${systemId}`);
  redirect(
    calendarReturn(formData, parsed.jobId, "Cleaning record saved.", {
      completed: "1",
    }),
  );
}

async function recordCleaningTowers(
  user: { id: string; organizationId: string },
  parsed: { jobId: string; systemIds: string[]; completionDate: string },
) {
  await db.$transaction(async (tx) => {
    const job = await lockCleaningJob(tx, parsed.jobId, user.organizationId);
    const targets = await tx.cleaningJobTower.findMany({
      where: {
        cleaningJobId: job.id,
        coolingTowerSystemId: { in: parsed.systemIds },
      },
      include: {
        completedByServiceEvent: { select: { eventDate: true, status: true } },
      },
      orderBy: { coolingTowerSystemId: "asc" },
    });
    if (targets.length !== new Set(parsed.systemIds).size)
      throw new Error("Every selected tower must belong to this cleaning job.");
    if (targets.every((target) => target.completedByServiceEventId)) {
      if (
        targets.some(
          ({ completedByServiceEvent: event }) =>
            !event ||
            event.status !== "ACTIVE" ||
            dateOnly(event.eventDate) !== parsed.completionDate,
        )
      )
        throw new Error(
          "One or more selected towers already has a different cleaning record. Review the saved visit.",
        );
      return;
    }
    if (targets.some((target) => target.completedByServiceEventId))
      throw new Error(
        "One or more selected towers already has a cleaning record.",
      );
    if (
      job.cleaningVisit.status === VisitStatus.CANCELLED ||
      job.cleaningVisit.deletedAt
    )
      throw new Error("A cancelled cleaning visit cannot be recorded.");

    for (const target of targets)
      await lockSystemCompliance(tx, target.coolingTowerSystemId);

    for (const target of targets) {
      const updated = await tx.visitActivity.updateMany({
        where: {
          visitId: job.cleaningVisitId,
          coolingTowerSystemId: target.coolingTowerSystemId,
          status: ActivityStatus.PLANNED,
        },
        data: {
          status: ActivityStatus.COMPLETED,
          performedDate: asUtc(parsed.completionDate),
        },
      });
      if (updated.count !== 1)
        throw new Error(
          "The tower must have exactly one pending cleaning activity.",
        );
      const event = await tx.serviceEvent.create({
        data: {
          coolingTowerSystemId: target.coolingTowerSystemId,
          eventType: "CLEANING_COMPLETED",
          eventDate: asUtc(parsed.completionDate),
          details: { cleaningJobId: parsed.jobId },
          notes: "Completed from linked cleaning schedule",
          recordedById: user.id,
        },
      });
      await tx.cleaningJobTower.update({
        where: { id: target.id },
        data: { completedByServiceEventId: event.id },
      });
      const projection = await rebuildSystemComplianceProjections(
        tx,
        target.coolingTowerSystemId,
      );
      await tx.auditLog.create({
        data: {
          entityType: "CleaningJobTower",
          entityId: target.id,
          action: "CLEANING_COMPLETED",
          reason: "Recorded actual cleaning from linked cleaning job",
          changedById: user.id,
          newValue: {
            cleaningJobId: parsed.jobId,
            systemId: target.coolingTowerSystemId,
            completionDate: parsed.completionDate,
            serviceEventId: event.id,
            generated: projection,
          },
        },
      });
    }

    const cleaningVisitId = job.cleaningVisitId;
    const remaining = await tx.visitActivity.count({
      where: {
        visitId: cleaningVisitId,
        status: ActivityStatus.PLANNED,
      },
    });
    if (remaining === 0) {
      const latest = await tx.visitActivity.aggregate({
        where: { visitId: cleaningVisitId, status: ActivityStatus.COMPLETED },
        _max: { performedDate: true },
      });
      await tx.visit.update({
        where: { id: cleaningVisitId },
        data: {
          status: VisitStatus.COMPLETED,
          performedDate: latest._max.performedDate,
        },
      });
    }
  });
}

export async function completeCleaningTowerAction(formData: FormData) {
  const user = await requireRole([
    UserRole.ADMIN,
    UserRole.OPERATIONS_MANAGER,
    UserRole.SCHEDULER,
    UserRole.TECHNICIAN,
  ]);
  const parsed = z
    .object({
      jobId: z.string().min(1),
      systemId: z.string().min(1),
      completionDate: z.string().date(),
    })
    .parse(Object.fromEntries(formData));
  if (parsed.completionDate > todayDateOnly())
    throw new Error("Actual cleaning cannot be recorded in the future.");
  await recordCleaningTowers(user, { ...parsed, systemIds: [parsed.systemId] });
  scheduleRefresh(parsed.jobId);
  revalidatePath(`/systems/${parsed.systemId}`);
  redirect(
    calendarReturn(formData, parsed.jobId, "Cleaning record saved.", {
      completed: "1",
    }),
  );
}

export async function cancelCleaningJobAction(formData: FormData) {
  const user = await requireRole(schedulingRoles);
  const parsed = z
    .object({
      jobId: z.string().min(1),
      cancel: z.enum(["BOTH", "ADD_ONLY", "CLEAN_ONLY"]),
      reason: z.string().trim().min(8).max(1000),
    })
    .parse(Object.fromEntries(formData));
  const cancelled = await db.$transaction(async (tx) => {
    const job = await lockCleaningJob(tx, parsed.jobId, user.organizationId);
    const visits = [
      ...(parsed.cancel !== "CLEAN_ONLY" ? [job.addVisit] : []),
      ...(parsed.cancel !== "ADD_ONLY" ? [job.cleaningVisit] : []),
    ].filter(
      (visit) =>
        visit.status !== VisitStatus.COMPLETED &&
        visit.status !== VisitStatus.CANCELLED &&
        !visit.deletedAt,
    );
    if (!visits.length) return false;
    for (const visit of visits) {
      await tx.visit.update({
        where: { id: visit.id },
        data: {
          status: VisitStatus.CANCELLED,
          activities: {
            updateMany: {
              where: { status: ActivityStatus.PLANNED },
              data: { status: ActivityStatus.CANCELLED },
            },
          },
        },
      });
    }
    if (parsed.cancel === "BOTH")
      await tx.cleaningJob.update({
        where: { id: job.id },
        data: { cancelledAt: new Date() },
      });
    await tx.auditLog.create({
      data: {
        entityType: "CleaningJob",
        entityId: job.id,
        action: "VISIT_CANCELLED",
        reason: parsed.reason,
        changedById: user.id,
        newValue: {
          cancelled: parsed.cancel,
          visitIds: visits.map(({ id }) => id),
        },
      },
    });
    return true;
  });
  scheduleRefresh(parsed.jobId);
  redirect(
    calendarReturn(
      formData,
      parsed.jobId,
      cancelled ? "Visit cancelled." : "No pending visits to cancel.",
      cancelled ? { cancelled: "1" } : {},
    ),
  );
}
