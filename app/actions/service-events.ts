"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { lockSystemCompliance } from "@/lib/obligation-projections";
import {
  parseServiceEventCommand,
  serviceEventInputFromFormData,
} from "@/lib/service-event-command";
import { recordServiceEvent } from "@/lib/service-event-recording";
import { serviceResponsibilityValues } from "@/lib/service-responsibility";
import { safeReturnPath, withWorkflowNotice } from "@/lib/workflow-context";

const submissionWarnings = {
  unverified:
    "This form was already used. Check Tower records before entering the work again.",
  changed:
    "This form already saved different details. Check Tower records before entering the work again.",
  inactive:
    "The record saved from this form was corrected or voided. Review Tower records before entering the work again.",
};

export async function recordServiceEventAction(formData: FormData) {
  const user = await requireRole([
    UserRole.ADMIN,
    UserRole.OPERATIONS_MANAGER,
    UserRole.SCHEDULER,
    UserRole.TECHNICIAN,
  ]);
  const systemId = z.string().min(1).parse(formData.get("systemId"));
  const submissionId = z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .safeParse(formData.get("submissionId"));
  if (!submissionId.success)
    redirect(
      withWorkflowNotice(
        `/systems/${encodeURIComponent(systemId)}?view=history&submissionWarning=1`,
        "This form is out of date. Check Tower records, then open a new form if you still need to save the work.",
      ),
    );
  const returnTo = safeReturnPath(formData.get("returnTo"));
  const command = parseServiceEventCommand(
    serviceEventInputFromFormData(formData),
  );
  const result = await recordServiceEvent({
    user,
    systemId,
    command,
    submissionId: submissionId.data,
  });
  if (result.submissionConflict)
    redirect(
      withWorkflowNotice(
        `/systems/${encodeURIComponent(systemId)}?view=history&submissionWarning=1`,
        submissionWarnings[result.submissionConflict],
      ),
    );
  revalidatePath("/");
  revalidatePath(`/systems/${systemId}`);
  if ("duplicateEventId" in result)
    redirect(
      withWorkflowNotice(
        returnTo ?? `/systems/${systemId}?event=${result.duplicateEventId}`,
        "This record was already saved.",
      ),
    );
  if (returnTo)
    redirect(
      withWorkflowNotice(
        returnTo,
        "Compliance record saved. Requirements and deadlines were recalculated.",
      ),
    );
  redirect(
    `/systems/${systemId}?event=${result.event.id}&sample=${result.projection.sampleCount}&inspection=${result.projection.inspectionCount}&maintenance=${result.projection.maintenanceCount}&reporting=${result.projection.reportingCount}&satisfied=${encodeURIComponent(result.satisfiedObligations.map((item) => item.obligationType).join(","))}`,
  );
}

export async function updateServiceResponsibilityAction(formData: FormData) {
  const user = await requireRole([UserRole.ADMIN, UserRole.OPERATIONS_MANAGER]);
  const returnTo = safeReturnPath(formData.get("returnTo"));
  const parsed = z
    .object({
      systemId: z.string().min(1),
      legionellaResponsibility: z.enum(serviceResponsibilityValues),
      laboratoryResultResponsibility: z.enum(serviceResponsibilityValues),
      bacteriologicalResponsibility: z.enum(serviceResponsibilityValues),
      inspectionResponsibility: z.enum(serviceResponsibilityValues),
      cleaningResponsibility: z.enum(serviceResponsibilityValues),
      waterTreatmentResponsibility: z.enum(serviceResponsibilityValues),
      regulatoryReportingResponsibility: z.enum(serviceResponsibilityValues),
      certificationResponsibility: z.enum(serviceResponsibilityValues),
      legionellaVendorName: z.string().trim().max(200).optional(),
      reason: z.string().trim().min(8).max(2000),
    })
    .parse(Object.fromEntries(formData));
  if (
    parsed.legionellaResponsibility === "OTHER_VENDOR" &&
    !parsed.legionellaVendorName
  )
    throw new Error("Enter the Legionella vendor name.");
  await db.$transaction(async (tx) => {
    await lockSystemCompliance(tx, parsed.systemId);
    const existing = await tx.coolingTowerSystem.findFirstOrThrow({
      where: {
        id: parsed.systemId,
        building: { customer: { organizationId: user.organizationId } },
      },
      select: {
        legionellaResponsibility: true,
        laboratoryResultResponsibility: true,
        bacteriologicalResponsibility: true,
        inspectionResponsibility: true,
        cleaningResponsibility: true,
        waterTreatmentResponsibility: true,
        regulatoryReportingResponsibility: true,
        certificationResponsibility: true,
        legionellaVendorName: true,
      },
    });
    await tx.coolingTowerSystem.update({
      where: { id: parsed.systemId },
      data: {
        legionellaResponsibility: parsed.legionellaResponsibility,
        laboratoryResultResponsibility: parsed.laboratoryResultResponsibility,
        bacteriologicalResponsibility: parsed.bacteriologicalResponsibility,
        inspectionResponsibility: parsed.inspectionResponsibility,
        cleaningResponsibility: parsed.cleaningResponsibility,
        waterTreatmentResponsibility: parsed.waterTreatmentResponsibility,
        regulatoryReportingResponsibility:
          parsed.regulatoryReportingResponsibility,
        certificationResponsibility: parsed.certificationResponsibility,
        legionellaVendorName:
          parsed.legionellaResponsibility === "OTHER_VENDOR"
            ? parsed.legionellaVendorName
            : null,
      },
    });
    await tx.reviewItem.updateMany({
      where: {
        entityType: "CoolingTowerSystem",
        entityId: parsed.systemId,
        title: { contains: "responsibility must be confirmed" },
        status: "OPEN",
      },
      data: { status: "RESOLVED", resolvedAt: new Date() },
    });
    await tx.auditLog.create({
      data: {
        entityType: "CoolingTowerSystem",
        entityId: parsed.systemId,
        action: "SERVICE_RESPONSIBILITY_UPDATED",
        reason: parsed.reason,
        changedById: user.id,
        previousValue: existing,
        newValue: parsed,
      },
    });
  });
  revalidatePath("/");
  revalidatePath("/deadlines");
  revalidatePath(`/systems/${parsed.systemId}`);
  if (returnTo)
    redirect(
      withWorkflowNotice(
        returnTo,
        "Service responsibilities saved. Work queues were updated.",
      ),
    );
  redirect(`/systems/${parsed.systemId}?view=settings&responsibility=1`);
}
