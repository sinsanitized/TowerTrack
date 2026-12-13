"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import {
  parseServiceEventCommand,
  serviceEventInputFromFormData,
} from "@/lib/service-event-command";
import {
  correctServiceEvent,
  voidServiceEvent,
} from "@/lib/service-event-history";
import { safeReturnPath, withWorkflowNotice } from "@/lib/workflow-context";

export async function correctServiceEventAction(formData: FormData) {
  const user = await requireRole([UserRole.ADMIN, UserRole.OPERATIONS_MANAGER]);
  const identifiers = z
    .object({
      eventId: z.string().min(1),
      reason: z.string().trim().min(8).max(2000),
    })
    .parse({
      eventId: String(formData.get("eventId") || ""),
      reason: String(formData.get("reason") || ""),
    });
  const command = parseServiceEventCommand(
    serviceEventInputFromFormData(formData),
  );
  const { replacementId, systemId } = await correctServiceEvent({
    user,
    eventId: identifiers.eventId,
    reason: identifiers.reason,
    command,
  });
  revalidatePath("/");
  revalidatePath("/calendar");
  revalidatePath("/customers");
  revalidatePath(`/systems/${systemId}`);
  const returnTo = safeReturnPath(formData.get("returnTo"));
  if (returnTo?.split(/[?#]/)[0] === "/history")
    redirect(
      withWorkflowNotice(returnTo, "Record corrected. Deadlines were updated."),
    );
  redirect(`/systems/${systemId}?view=history&correctedEvent=${replacementId}`);
}

export async function voidServiceEventAction(formData: FormData) {
  const user = await requireRole([UserRole.ADMIN, UserRole.OPERATIONS_MANAGER]);
  const parsed = z
    .object({
      eventId: z.string().min(1),
      reason: z.string().trim().min(8).max(2000),
      confirmVoid: z.literal("yes"),
    })
    .parse({
      eventId: String(formData.get("eventId") || ""),
      reason: String(formData.get("reason") || ""),
      confirmVoid: String(formData.get("confirmVoid") || ""),
    });
  const { systemId } = await voidServiceEvent({
    user,
    eventId: parsed.eventId,
    reason: parsed.reason,
  });
  revalidatePath("/");
  revalidatePath("/calendar");
  revalidatePath(`/systems/${systemId}`);
  const returnTo = safeReturnPath(formData.get("returnTo"));
  if (returnTo?.split(/[?#]/)[0] === "/history")
    redirect(
      withWorkflowNotice(
        returnTo,
        "Record marked invalid. Deadlines were updated.",
      ),
    );
  redirect(`/systems/${systemId}?view=history&voidedEvent=1`);
}
