import type { Prisma } from "@prisma/client";

export async function lockCleaningJob(
  tx: Prisma.TransactionClient,
  jobId: string,
  organizationId: string,
) {
  await tx.$queryRaw`
    SELECT job.id
    FROM "CleaningJob" job
    JOIN "Building" building ON building.id = job."buildingId"
    JOIN "Customer" customer ON customer.id = building."customerId"
    WHERE job.id = ${jobId} AND customer."organizationId" = ${organizationId}
    FOR UPDATE OF job
  `;
  return tx.cleaningJob.findFirstOrThrow({
    where: { id: jobId, building: { customer: { organizationId } } },
    include: { addVisit: true, cleaningVisit: true },
  });
}

export async function lockLinkedCleaningVisit(
  tx: Prisma.TransactionClient,
  eventId: string,
  organizationId: string,
) {
  const link = await tx.cleaningJobTower.findUnique({
    where: { completedByServiceEventId: eventId },
    select: { id: true, cleaningJobId: true, coolingTowerSystemId: true },
  });
  if (!link) return null;
  const job = await lockCleaningJob(tx, link.cleaningJobId, organizationId);
  return { link, visit: job.cleaningVisit };
}

export async function updateLinkedCleaningEvidence(
  tx: Prisma.TransactionClient,
  linked: NonNullable<Awaited<ReturnType<typeof lockLinkedCleaningVisit>>>,
  replacement: { id: string; eventDate: Date } | null,
) {
  const { link, visit } = linked;
  await tx.cleaningJobTower.update({
    where: { id: link.id },
    data: { completedByServiceEventId: replacement?.id ?? null },
  });
  await tx.visitActivity.updateMany({
    where: {
      visitId: visit.id,
      coolingTowerSystemId: link.coolingTowerSystemId,
      status: "COMPLETED",
    },
    data: {
      performedDate: replacement?.eventDate ?? null,
      dateSource: "CORRECTION",
      ...(replacement
        ? {}
        : {
            status: visit.status === "CANCELLED" ? "CANCELLED" : "PLANNED",
          }),
    },
  });
  if (visit.status !== "COMPLETED") return;

  const latest = await tx.visitActivity.findFirst({
    where: {
      visitId: visit.id,
      status: "COMPLETED",
      performedDate: { not: null },
    },
    orderBy: { performedDate: "desc" },
    select: { performedDate: true },
  });
  await tx.visit.update({
    where: { id: visit.id },
    data: {
      performedDate: replacement
        ? (latest?.performedDate ?? replacement.eventDate)
        : null,
      status: replacement ? "COMPLETED" : latest ? "IN_PROGRESS" : "PLANNED",
    },
  });
}
