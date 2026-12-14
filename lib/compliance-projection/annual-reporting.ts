import type { Prisma } from "@prisma/client";
import { asUtc, dateOnly } from "@/lib/date";
import {
  annualNysCertificationObligation,
  annualSummertimeHyperhalogenationObligation,
} from "@/lib/obligation-engine";
import { RuleConfigurationError } from "@/lib/rule-profile";
import { obligationData } from "@/lib/compliance-projection/data";
import { verifiedServiceEventWhere } from "@/lib/compliance-projection/evidence";
import {
  createRuleConfigResolver,
  sharedRuleProfilesForReplay,
} from "@/lib/compliance-projection/rules";

export const annualReportingTypes = [
  "NYS_ANNUAL_CERTIFICATION",
  "SUMMERTIME_HYPERHALOGENATION_DUE",
];

export async function missingAnnualReporting(
  tx: Prisma.TransactionClient,
  scope: { organizationId: string; systemIds: string[] },
  today: string,
) {
  const year = Number(today.slice(0, 4));
  const start = asUtc(`${year}-01-01`);
  const end = asUtc(`${year}-12-31`);
  const summerStart = asUtc(`${year}-07-01`);
  const summerEnd = asUtc(`${year}-08-31`);
  const period = { gte: start, lte: end };
  if (!scope.systemIds.length) return new Map<string, AnnualReportingRow[]>();
  const systems = await tx.coolingTowerSystem.findMany({
    where: {
      id: { in: scope.systemIds },
      active: true,
      building: { customer: { organizationId: scope.organizationId } },
      serviceEvents: {
        some: {
          ...verifiedServiceEventWhere,
          eventDate: { lte: asUtc(today) },
        },
      },
      OR: annualReportingTypes.map((obligationType) => ({
        reportingObligations: {
          none: { obligationType, latestDueDate: period },
        },
      })),
    },
    include: {
      building: { include: { customer: { select: { organizationId: true } } } },
      ruleProfile: { include: { rules: true } },
      ruleAssignments: {
        include: { ruleProfile: { include: { rules: true } } },
      },
      reportingObligations: {
        where: {
          obligationType: { in: annualReportingTypes },
          latestDueDate: period,
        },
        select: { obligationType: true },
      },
      serviceEvents: {
        where: {
          ...verifiedServiceEventWhere,
          eventDate: { lte: asUtc(today) },
        },
        orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }],
        take: 1,
        select: { id: true, eventDate: true, eventType: true },
      },
    },
  });
  if (!systems.length) return new Map<string, AnnualReportingRow[]>();

  const ids = systems.map(({ id }) => id);
  const [profiles, lifecycle] = await Promise.all([
    tx.ruleProfile.findMany(sharedRuleProfilesForReplay),
    tx.serviceEvent.groupBy({
      by: ["coolingTowerSystemId", "eventType"],
      where: {
        ...verifiedServiceEventWhere,
        coolingTowerSystemId: { in: ids },
        AND: [
          { eventDate: { lte: asUtc(today) } },
          {
            OR: [
              { eventType: "SHUTDOWN", eventDate: { lte: summerStart } },
              { eventType: "STARTUP", eventDate: { lte: summerEnd } },
              {
                eventType: "SUMMERTIME_HYPERHALOGENATION",
                eventDate: { gte: summerStart, lte: summerEnd },
              },
            ],
          },
        ],
      },
      _max: { eventDate: true },
    }),
  ]);
  const eventDates = new Map(
    lifecycle.map((row) => [
      `${row.coolingTowerSystemId}:${row.eventType}`,
      row._max.eventDate,
    ]),
  );
  const result = new Map<string, AnnualReportingRow[]>();
  for (const system of systems) {
    const [trigger] = system.serviceEvents;
    if (!trigger) continue;
    const configFor = createRuleConfigResolver(system, profiles);
    const operating = !["FULLY_SHUT_DOWN", "SEASONALLY_INACTIVE"].includes(
      system.operatingStatus,
    );
    const resolve = (date: string) => {
      try {
        return configFor(date, operating);
      } catch (error) {
        if (error instanceof RuleConfigurationError) return null;
        throw error;
      }
    };
    const certification = resolve(`${year}-11-01`);
    const current = resolve(today);
    const existing = new Set(
      system.reportingObligations.map((row) => row.obligationType),
    );
    const rows = [];
    if (
      certification?.includesNys &&
      certification.annualCertificationEnabled &&
      !existing.has("NYS_ANNUAL_CERTIFICATION")
    ) {
      rows.push(
        annualNysCertificationObligation(
          trigger.id,
          year,
          certification.ruleSetVersion ?? system.ruleProfile.id,
          certification.sourceCitations?.annualCertification ?? undefined,
        ),
      );
    }
    const shutdown = eventDates.get(`${system.id}:SHUTDOWN`);
    const startup = eventDates.get(`${system.id}:STARTUP`);
    if (
      current?.isNyc &&
      current.hyperhalogenationEnabled !== false &&
      !existing.has("SUMMERTIME_HYPERHALOGENATION_DUE") &&
      !eventDates.has(`${system.id}:SUMMERTIME_HYPERHALOGENATION`) &&
      (!shutdown || (startup && startup > shutdown))
    ) {
      rows.push(
        annualSummertimeHyperhalogenationObligation(
          trigger.id,
          year,
          current.ruleSetVersion,
        ),
      );
    }
    if (rows.length)
      result.set(
        system.id,
        rows.map((row) => {
          const data = obligationData(
            row,
            system.id,
            today,
            "REPORTING_ACTION",
          );
          return {
            ...data,
            status:
              data.latestDueDate && dateOnly(data.latestDueDate) < today
                ? "MISSED"
                : data.status,
            obligationType: row.obligationType,
            triggerEvent: trigger,
            completedByEvent: null,
            completedByEventId: null,
            createdAt: trigger.eventDate,
            updatedAt: trigger.eventDate,
          };
        }),
      );
  }
  return result;
}

type AnnualReportingRow = Prisma.ReportingObligationGetPayload<{
  include: {
    triggerEvent: { select: { id: true; eventDate: true; eventType: true } };
    completedByEvent: { select: { id: true; status: true; eventDate: true } };
  };
}>;
