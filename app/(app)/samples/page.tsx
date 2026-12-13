import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { PageHeader } from "@/components/page-header";
import { ComplianceDate } from "@/components/compliance-date";
import { StatusBadge } from "@/components/status-badge";
import { ClickableRow } from "@/components/clickable-row";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { dateOnly, formatDate } from "@/lib/date";
import { formatLegionellaResult, plainEnumLabel } from "@/lib/labels";
import { buttonClass } from "@/lib/button-variants";
import {
  matchesSampleQueueFilter,
  sampleQueueFilters,
  sampleQueueState,
  sortSampleQueue,
  type SampleQueueFilter,
  type SampleQueueState,
} from "@/lib/sample-queue";
import { serviceResponsibilityLabel } from "@/lib/service-responsibility";
import { withReturnPath } from "@/lib/workflow-context";
import { eventEntryHref } from "@/lib/event-entry-intent";

const filterLabels: Record<SampleQueueFilter, string> = {
  RESULTS_NEEDED: "Enter results",
  RESPONSIBILITY_NEEDED: "Responsibility needed",
  WAITING: "Waiting externally",
  COMPLETED: "Completed",
};

const statePresentation: Record<
  SampleQueueState,
  {
    color: "GREEN" | "YELLOW" | "PURPLE" | "GRAY";
    label: string;
    article: string;
  }
> = {
  RESPONSIBILITY_UNKNOWN: {
    color: "PURPLE",
    label: "Responsibility unknown",
    article: "border-l-purple-500 bg-purple-50/40",
  },
  ACTION_NEEDED: {
    color: "YELLOW",
    label: "Enter result",
    article: "border-l-amber-500 bg-amber-50/40",
  },
  WAITING_EXTERNAL: {
    color: "PURPLE",
    label: "Waiting on another party",
    article: "border-l-purple-400 bg-purple-50/30",
  },
  REFERENCE_ONLY: {
    color: "GRAY",
    label: "Reference only",
    article: "border-l-slate-300 bg-slate-50/60",
  },
  COMPLETED: {
    color: "GREEN",
    label: "Result entered",
    article: "border-l-emerald-500 bg-emerald-50/30",
  },
};

function requestedFilter(
  value: string | string[] | undefined,
): SampleQueueFilter {
  return typeof value === "string" &&
    sampleQueueFilters.includes(value as SampleQueueFilter)
    ? (value as SampleQueueFilter)
    : "RESULTS_NEEDED";
}

export default async function SamplesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const query = await searchParams;
  const filter = requestedFilter(query.status);
  const search =
    typeof query.q === "string" ? query.q.trim().toLowerCase() : "";
  const workflowNotice =
    typeof query.workflowNotice === "string" ? query.workflowNotice : null;
  const requestedPage = Number.parseInt(
    typeof query.page === "string" ? query.page : "1",
    10,
  );
  const pageSize = 15;
  const baseSystemWhere: Prisma.CoolingTowerSystemWhereInput = {
    AND: [
      {
        OR: [
          { legionellaResponsibility: null },
          { legionellaResponsibility: { not: "CUSTOMER" } },
        ],
      },
    ],
    building: { customer: { organizationId: user.organizationId } },
    ...(search
      ? {
          OR: [
            { systemName: { contains: search, mode: "insensitive" } },
            {
              internalJobNumber: { contains: search, mode: "insensitive" },
            },
            {
              building: {
                buildingName: { contains: search, mode: "insensitive" },
              },
            },
            {
              building: {
                customer: {
                  name: { contains: search, mode: "insensitive" },
                },
              },
            },
          ],
        }
      : {}),
  };
  const stateWhere = (
    requestedFilter: SampleQueueFilter,
  ): Prisma.ServiceEventWhereInput => ({
    eventType: "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
    status: "ACTIVE",
    labResultsForSample:
      requestedFilter === "COMPLETED" ? { some: {} } : { none: {} },
    coolingTowerSystem: {
      AND: [
        baseSystemWhere,
        requestedFilter === "RESULTS_NEEDED"
          ? { laboratoryResultResponsibility: "OUR_COMPANY" }
          : requestedFilter === "RESPONSIBILITY_NEEDED"
            ? { laboratoryResultResponsibility: null }
            : requestedFilter === "WAITING"
              ? {
                  laboratoryResultResponsibility: {
                    in: ["CUSTOMER", "OTHER_VENDOR", "NOT_TRACKED"],
                  },
                }
              : {},
      ],
    },
  });
  const [filterCounts, selectedCount] = await Promise.all([
    Promise.all(
      sampleQueueFilters.map((item) =>
        db.serviceEvent.count({ where: stateWhere(item) }),
      ),
    ),
    db.serviceEvent.count({ where: stateWhere(filter) }),
  ]);
  const pageCount = Math.max(1, Math.ceil(selectedCount / pageSize));
  const page = Number.isFinite(requestedPage)
    ? Math.min(Math.max(requestedPage, 1), pageCount)
    : 1;
  const samples = await db.serviceEvent.findMany({
    where: stateWhere(filter),
    orderBy:
      filter === "COMPLETED"
        ? [{ eventDate: "desc" }, { createdAt: "desc" }]
        : [{ eventDate: "asc" }, { createdAt: "asc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    include: {
      coolingTowerSystem: {
        include: { building: { include: { customer: true } } },
      },
      labResultsForSample: { orderBy: { receivedDate: "desc" }, take: 1 },
    },
  });
  const queue = sortSampleQueue(
    samples.map((sample) => ({
      ...sample,
      eventDateValue: sample.eventDate,
      eventDate: dateOnly(sample.eventDate),
      responsibility: sample.coolingTowerSystem.laboratoryResultResponsibility,
      resultEntered: sample.labResultsForSample.length > 0,
    })),
  );
  const counts: Record<SampleQueueFilter, number> = {
    RESULTS_NEEDED: filterCounts[0],
    RESPONSIBILITY_NEEDED: filterCounts[1],
    WAITING: filterCounts[2],
    COMPLETED: filterCounts[3],
  };
  const visibleSamples = queue.filter((item) =>
    matchesSampleQueueFilter(item, filter),
  );
  const pageHref = (nextPage: number) => {
    const params = new URLSearchParams({ status: filter });
    if (search) params.set("q", search);
    if (nextPage > 1) params.set("page", String(nextPage));
    return `/samples?${params}`;
  };

  const sampleReturnTo = pageHref(page);

  return (
    <>
      <PageHeader
        eyebrow="Sample follow-up"
        title="Sample results"
        description="Resolve missing Legionella results first, then review completed sample records."
      />
      {workflowNotice && (
        <div
          className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-950"
          role="status"
        >
          {workflowNotice}
          {visibleSamples.length > 0 && filter === "RESULTS_NEEDED"
            ? " Continue with the next sample below."
            : null}
        </div>
      )}
      <section
        className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
        aria-label="Sample status summary"
      >
        {sampleQueueFilters.map((item) => {
          const selected = filter === item;
          const color =
            item === "RESULTS_NEEDED"
              ? "border-amber-400 bg-amber-50 text-amber-950"
              : item === "RESPONSIBILITY_NEEDED"
                ? "border-purple-300 bg-purple-50 text-purple-950"
                : item === "WAITING"
                  ? "border-purple-300 bg-purple-50 text-purple-950"
                  : item === "COMPLETED"
                    ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                    : "border-slate-300 bg-white text-slate-800";
          return (
            <Link
              key={item}
              href={`/samples?status=${item}${search ? `&q=${encodeURIComponent(search)}` : ""}`}
              aria-current={selected ? "page" : undefined}
              className={`flex min-h-16 items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors ${color} ${selected ? "ring-2 ring-emerald-800 ring-offset-2" : "hover:border-emerald-500"}`}
            >
              <div className="text-sm font-black">{filterLabels[item]}</div>
              <div className="text-xl font-black">{counts[item]}</div>
            </Link>
          );
        })}
      </section>
      <form
        className="panel mb-5 grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end"
        method="get"
      >
        <input type="hidden" name="status" value={filter} />
        <p className="text-sm font-bold text-slate-700 sm:col-span-3">
          {filter === "RESULTS_NEEDED"
            ? "Start with the oldest sample and enter the laboratory result shown on its report."
            : filter === "RESPONSIBILITY_NEEDED"
              ? "Assign who handles laboratory results before expecting result-entry work in your queue."
              : filter === "WAITING"
                ? "These results are handled by another party. Follow up only when needed."
                : "These results are complete. Open a row to review its record."}
        </p>
        <label className="grow">
          <span className="label">
            Find a customer, facility, tower, or job
          </span>
          <input
            className="field mt-1"
            type="search"
            name="q"
            defaultValue={typeof query.q === "string" ? query.q : ""}
            placeholder="Search samples"
          />
        </label>
        <button className={buttonClass("secondary", "min-h-11 justify-center")}>
          Search
        </button>
        {(search || filter !== "RESULTS_NEEDED") && (
          <Link
            className={buttonClass("secondary", "min-h-11 justify-center")}
            href="/samples"
          >
            Reset
          </Link>
        )}
      </form>
      <div className="panel divide-y divide-slate-200 overflow-hidden">
        {visibleSamples.map((sample) => {
          const result = sample.labResultsForSample[0];
          const state = sampleQueueState(sample);
          const presentation = statePresentation[state];
          const responsibility =
            sample.coolingTowerSystem.laboratoryResultResponsibility;
          const statusLabel =
            state === "WAITING_EXTERNAL"
              ? responsibility === "CUSTOMER"
                ? "Waiting on customer"
                : "Waiting on vendor"
              : presentation.label;
          const primaryHref =
            state === "ACTION_NEEDED"
              ? withReturnPath(
                  eventEntryHref({
                    type: "result",
                    towerId: sample.coolingTowerSystemId,
                    sampleEventId: sample.id,
                  }),
                  sampleReturnTo,
                )
              : state === "RESPONSIBILITY_UNKNOWN"
                ? withReturnPath(
                    `/systems/${sample.coolingTowerSystemId}/edit?focus=laboratoryResultResponsibility#service-responsibilities`,
                    sampleReturnTo,
                  )
                : withReturnPath(
                    `/systems/${sample.coolingTowerSystemId}?view=history`,
                    sampleReturnTo,
                  );
          const primaryLabel =
            state === "ACTION_NEEDED"
              ? "Enter laboratory result"
              : state === "RESPONSIBILITY_UNKNOWN"
                ? "Assign responsibility"
                : state === "WAITING_EXTERNAL"
                  ? "View waiting details"
                  : state === "COMPLETED"
                    ? "View sample record"
                    : "Open tower";
          return (
            <ClickableRow
              as="article"
              key={sample.id}
              href={primaryHref}
              label={`${primaryLabel} for ${sample.coolingTowerSystem.systemName}`}
              className={`record-row grid gap-5 border-l-4 p-5 xl:grid-cols-[minmax(250px,1.15fr)_minmax(180px,.7fr)_minmax(230px,.9fr)_auto] xl:items-center ${presentation.color === "YELLOW" ? "urgency-amber" : presentation.color === "PURPLE" ? "urgency-purple" : presentation.color === "GREEN" ? "border-l-emerald-600" : "border-l-slate-300"}`}
            >
              <div className="identity-block">
                <div className="font-black">
                  {sample.coolingTowerSystem.systemName}
                </div>
                <div className="text-sm font-bold text-slate-700">
                  {sample.coolingTowerSystem.building.buildingName}
                </div>
                <div className="text-xs text-slate-600">
                  {sample.coolingTowerSystem.building.customer.name}
                </div>
                <div className="mt-3">
                  <StatusBadge color={presentation.color} label={statusLabel} />
                </div>
              </div>
              <div className="date-block">
                <ComplianceDate
                  value={sample.eventDateValue}
                  label="Sample collected"
                  compact
                />
              </div>
              <div className="min-w-0">
                <div className="label">Laboratory result</div>
                <div className="mt-1 font-black">
                  {result
                    ? formatLegionellaResult(result.cfuPerMl)
                    : "No result entered"}
                </div>
                {result ? (
                  <div className="mt-1 text-xs text-slate-600">
                    {plainEnumLabel(result.level)} · Received{" "}
                    {formatDate(result.receivedDate)}
                  </div>
                ) : (
                  <div className="mt-1 text-xs font-bold text-slate-700">
                    {serviceResponsibilityLabel(responsibility)}
                  </div>
                )}
              </div>
              <div className="text-sm font-black text-emerald-900">
                {primaryLabel} <span aria-hidden>→</span>
              </div>
            </ClickableRow>
          );
        })}
        {!visibleSamples.length && (
          <div className="p-8 text-center">
            <h2 className="font-black">No samples match this view</h2>
            <p className="mt-1 text-sm text-slate-600">
              Choose another status or clear the search.
            </p>
          </div>
        )}
        {pageCount > 1 && (
          <nav
            className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 p-4"
            aria-label="Sample queue pages"
          >
            {page > 1 ? (
              <Link className="btn" href={pageHref(page - 1)}>
                ← Previous {pageSize}
              </Link>
            ) : (
              <span />
            )}
            <span className="text-sm font-bold text-slate-700">
              Page {page} of {pageCount} · {selectedCount} samples
            </span>
            {page < pageCount ? (
              <Link className="btn" href={pageHref(page + 1)}>
                Next {pageSize} →
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </div>
    </>
  );
}
