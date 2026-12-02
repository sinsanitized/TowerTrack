import { dateOnly, todayDateOnly } from "@/lib/date";
import {
  annualNysCertificationObligation,
  annualSummertimeHyperhalogenationObligation,
} from "@/lib/obligation-engine";
import { isUnverifiedLegacyEvent } from "@/lib/legacy-import/safety";
import {
  projectionSystemInclude,
  type ProjectionTransaction,
} from "@/lib/compliance-projection/context";
import {
  detailNumber,
  obligationData,
  projectionObligationId,
} from "@/lib/compliance-projection/data";
import { replayServiceEvents } from "@/lib/compliance-projection/event-replay";
import {
  markOverdueAsMissed,
  prepareProjectionRebuild,
} from "@/lib/compliance-projection/lifecycle";
import { reconcilePlannedVisits } from "@/lib/compliance-projection/planned-visits";
import { createRuleConfigResolver } from "@/lib/compliance-projection/rules";
import { finalizeProjectionStatus } from "@/lib/compliance-projection/status";

export { projectionObligationId } from "@/lib/compliance-projection/data";

export async function lockSystemCompliance(
  tx: ProjectionTransaction,
  systemId: string,
) {
  await tx.$queryRaw<Array<{ locked: string | null }>>`
    SELECT pg_advisory_xact_lock(hashtextextended(${systemId}, 0))::text AS locked
  `;
}

export async function rebuildSystemComplianceProjections(
  tx: ProjectionTransaction,
  systemId: string,
  today = todayDateOnly(),
) {
  await lockSystemCompliance(tx, systemId);
  const system = await tx.coolingTowerSystem.findUniqueOrThrow({
    where: { id: systemId },
    include: projectionSystemInclude,
  });
  system.serviceEvents = system.serviceEvents.filter(
    (event) => !isUnverifiedLegacyEvent(event.details),
  );

  const [recordedSamples, baseProfiles] = await Promise.all([
    tx.serviceEvent.findMany({
      where: {
        coolingTowerSystemId: systemId,
        eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
        status: "ACTIVE",
      },
      orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }],
    }),
    tx.ruleProfile.findMany({
      where: {
        organizationId: null,
        jurisdictionMode: {
          in: ["NYC_CHAPTER_8_2026_PLUS_NYS_PART_4", "NYS_PART_4_ONLY"],
        },
      },
      include: { rules: true },
      orderBy: { effectiveStartDate: "desc" },
    }),
  ]);
  const verifiedRecordedSamples = recordedSamples.filter(
    (event) => !isUnverifiedLegacyEvent(event.details),
  );
  const previouslyMissedIds = await prepareProjectionRebuild(
    tx,
    systemId,
    today,
  );
  const initiallyOperating = ![
    "FULLY_SHUT_DOWN",
    "SEASONALLY_INACTIVE",
  ].includes(system.operatingStatus);
  const ruleConfigForDate = createRuleConfigResolver(system, baseProfiles);

  const annualTriggerEventId = system.serviceEvents[0]?.id;
  const currentCertificationYear = Number(today.slice(0, 4));
  const explicitCertificationYears = system.serviceEvents
    .filter((event) => {
      const details = event.details as { reportType?: unknown } | null;
      return (
        event.eventType === "REPORT_SUBMITTED" &&
        details?.reportType === "NYS_ANNUAL_CERTIFICATION"
      );
    })
    .map((event) => detailNumber(event.details, "certificationYear"))
    .filter(
      (year): year is number =>
        year != null && Number.isInteger(year) && year >= 2000 && year <= 2200,
    );
  const ensureAnnualCertification = async (year: number) => {
    if (!annualTriggerEventId) return;
    const config = ruleConfigForDate(`${year}-11-01`, initiallyOperating);
    if (!config.includesNys || !config.annualCertificationEnabled) return;
    const annual = annualNysCertificationObligation(
      annualTriggerEventId,
      year,
      config.ruleSetVersion ?? system.ruleProfile.id,
      config.sourceCitations?.annualCertification ?? undefined,
    );
    await tx.reportingObligation.createMany({
      data: [
        {
          ...obligationData(
            annual,
            systemId,
            today,
            "REPORTING_ACTION",
            previouslyMissedIds,
          ),
          obligationType: annual.obligationType,
        },
      ],
      skipDuplicates: true,
    });
  };
  for (const year of new Set([
    currentCertificationYear,
    ...explicitCertificationYears,
  ]))
    await ensureAnnualCertification(year);

  const operating = await replayServiceEvents({
    tx,
    system,
    recordedSamples: verifiedRecordedSamples,
    today,
    initiallyOperating,
    previouslyMissedIds,
    ruleConfigForDate,
  });
  const currentRuleConfig = ruleConfigForDate(today, operating);

  if (
    currentRuleConfig.isNyc &&
    system.serviceEvents.length &&
    currentRuleConfig.hyperhalogenationEnabled !== false
  ) {
    const currentYear = Number(today.slice(0, 4));
    const completedThisYear = system.serviceEvents.some((item) => {
      const date = dateOnly(item.eventDate);
      return (
        item.eventType === "SUMMERTIME_HYPERHALOGENATION" &&
        date >= `${currentYear}-07-01` &&
        date <= `${currentYear}-08-31`
      );
    });
    const obligationYear = completedThisYear ? currentYear + 1 : currentYear;
    const summerStart = `${obligationYear}-07-01`;
    const summerEnd = `${obligationYear}-08-31`;
    const shutdownBeforeSummer = system.serviceEvents
      .filter(
        (item) =>
          item.eventType === "SHUTDOWN" &&
          dateOnly(item.eventDate) <= summerStart,
      )
      .at(-1);
    const startupBeforeSummerEnd = system.serviceEvents.some(
      (item) =>
        item.eventType === "STARTUP" &&
        (!shutdownBeforeSummer ||
          item.eventDate > shutdownBeforeSummer.eventDate) &&
        dateOnly(item.eventDate) <= summerEnd,
    );
    if (!shutdownBeforeSummer || startupBeforeSummerEnd) {
      const annual = annualSummertimeHyperhalogenationObligation(
        system.serviceEvents[0].id,
        obligationYear,
        currentRuleConfig.ruleSetVersion,
      );
      await tx.reportingObligation.createMany({
        data: [
          {
            ...obligationData(
              annual,
              systemId,
              today,
              "REPORTING_ACTION",
              previouslyMissedIds,
            ),
            obligationType: annual.obligationType,
          },
        ],
        skipDuplicates: true,
      });
    }
  }

  if (
    currentRuleConfig.includesNys &&
    currentRuleConfig.annualCertificationEnabled &&
    annualTriggerEventId
  ) {
    const currentAnnualId = projectionObligationId(
      "REPORTING_ACTION",
      annualTriggerEventId,
      `NYS_ANNUAL_CERTIFICATION:${currentCertificationYear}`,
    );
    const currentAnnual = await tx.reportingObligation.findUnique({
      where: { id: currentAnnualId },
      select: { status: true },
    });
    if (currentAnnual?.status === "COMPLETED")
      await ensureAnnualCertification(currentCertificationYear + 1);
  }

  await markOverdueAsMissed(tx, systemId, today);
  const [sample, inspection, reporting, maintenance] = await Promise.all([
    tx.sampleObligation.findMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
      },
    }),
    tx.inspectionObligation.findMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
      },
    }),
    tx.reportingObligation.findMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
      },
    }),
    tx.maintenanceObligation.findMany({
      where: {
        coolingTowerSystemId: systemId,
        status: { in: ["PENDING", "SCHEDULED", "OVERDUE"] },
      },
    }),
  ]);
  await reconcilePlannedVisits(tx, system, {
    sample,
    inspection,
    reporting,
    maintenance,
  });
  const open = [...sample, ...inspection, ...reporting, ...maintenance].map(
    (item) => ({
      latestDueDate: item.latestDueDate,
      priority: item.priority,
      reason: item.reason,
    }),
  );
  const status = await finalizeProjectionStatus(
    tx,
    system,
    today,
    operating,
    open,
  );

  return {
    sampleCount: sample.length,
    inspectionCount: inspection.length,
    reportingCount: reporting.length,
    maintenanceCount: maintenance.length,
    status,
  };
}
