import { WorkActionIcon } from "@/components/work-action-icon";
import { StatusBadge } from "@/components/status-badge";
import { visitStatusColor } from "@/lib/visit-status";
import { withWorkflowParams } from "@/lib/workflow-context";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  MapPin,
  Plus,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { CleaningJobForm } from "@/components/cleaning-job-form";
import { CalendarJobDetails } from "@/components/calendar-job-details";
import { requireUser } from "@/lib/auth";
import { calendarGridBounds } from "@/lib/cleaning-schedule";
import {
  addDays,
  asUtc,
  dateOnly,
  formatDate,
  todayDateOnly,
} from "@/lib/date";
import { db } from "@/lib/db";
import { plainEnumLabel } from "@/lib/labels";

function monthTitle(month: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(asUtc(`${month}-01`));
}

function moveMonth(month: string, amount: number) {
  const value = asUtc(`${month}-01`);
  value.setUTCMonth(value.getUTCMonth() + amount);
  return dateOnly(value).slice(0, 7);
}

function CalendarVisitCard({
  visit,
  href,
  compact = false,
}: {
  visit: {
    activity: string;
    phase: "ADD" | "CLEAN" | "OTHER";
    address: string;
    building: string;
    towers: string[];
    status: Parameters<typeof visitStatusColor>[0];
    scheduledDate: string;
    calendarDate: string;
    technician?: string;
  };
  href: string;
  compact?: boolean;
}) {
  const activityStyle = {
    ADD: { action: "CHEMICAL_ADDITION", color: "bg-violet-50 text-violet-950" },
    CLEAN: { action: "CLEANING_COMPLETED", color: "bg-sky-50 text-sky-950" },
    OTHER: { action: "", color: "bg-slate-50 text-slate-950" },
  }[visit.phase];
  return (
    <Link
      href={href}
      className={`block min-w-0 rounded-lg border border-slate-200 bg-white hover:bg-sky-50 ${compact ? "p-2 text-xs" : "p-4 text-sm"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={`inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 font-bold ${activityStyle.color}`}
        >
          <WorkActionIcon action={activityStyle.action} />
          {visit.activity}
        </span>
        <StatusBadge
          color={visitStatusColor(visit.status)}
          label={plainEnumLabel(visit.status)}
          compact={compact}
        />
      </div>
      <p className="mt-1 flex items-start gap-1.5 rounded-md bg-slate-50 px-1.5 py-0.5 font-bold text-slate-950">
        <MapPin aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 break-words">{visit.address}</span>
      </p>
      <p className="mt-1 flex items-start gap-1.5 rounded-md bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-950">
        <Layers aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 break-words">
          {visit.towers.length
            ? `Towers: ${visit.towers.join(", ")}`
            : "Building-wide visit"}
        </span>
      </p>
      {visit.calendarDate !== visit.scheduledDate && (
        <p className="mt-1 text-slate-700">
          Originally planned: {formatDate(visit.scheduledDate)}
        </p>
      )}
      {!compact && (
        <p className="mt-1 text-slate-600">
          {visit.building}
          {visit.technician ? ` · ${visit.technician}` : ""}
        </p>
      )}
    </Link>
  );
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const today = todayDateOnly();
  const requestedMonth =
    typeof params.month === "string" ? params.month : today.slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)
    ? requestedMonth
    : today.slice(0, 7);
  const bounds = calendarGridBounds(month);
  const buildingFilter =
    typeof params.building === "string" ? params.building : "";
  const statusFilter = typeof params.status === "string" ? params.status : "";
  const technicianFilter =
    typeof params.technician === "string" ? params.technician : "";
  const typeFilter = typeof params.type === "string" ? params.type : "";
  const calendarPath = withWorkflowParams("/calendar", {
    month,
    building: buildingFilter || null,
    status: statusFilter || null,
    technician: technicianFilter || null,
    type: typeFilter || null,
    day: typeof params.day === "string" ? params.day : null,
  });
  const calendarHref = (changes: Record<string, string | null>) =>
    withWorkflowParams(calendarPath, changes);
  const [buildings, technicians, visits, selectedJob] = await Promise.all([
    db.building.findMany({
      where: {
        active: true,
        deletedAt: null,
        customer: { organizationId: user.organizationId },
      },
      include: {
        systems: {
          where: { active: true, deletedAt: null },
          orderBy: { systemName: "asc" },
        },
      },
      orderBy: { buildingName: "asc" },
    }),
    db.user.findMany({
      where: {
        organizationId: user.organizationId,
        active: true,
        role: { in: ["TECHNICIAN", "OPERATIONS_MANAGER"] },
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    db.visit.findMany({
      where: {
        OR: [
          {
            scheduledDate: {
              gte: asUtc(bounds.start),
              lt: asUtc(bounds.endExclusive),
            },
          },
          {
            status: "COMPLETED",
            performedDate: {
              gte: asUtc(bounds.start),
              lt: asUtc(bounds.endExclusive),
            },
          },
          {
            cleanForCleaningJob: { isNot: null },
            activities: {
              some: {
                status: "COMPLETED",
                performedDate: {
                  gte: asUtc(bounds.start),
                  lt: asUtc(bounds.endExclusive),
                },
              },
            },
          },
        ],
        deletedAt: null,
        building: { customer: { organizationId: user.organizationId } },
        ...(buildingFilter ? { buildingId: buildingFilter } : {}),
        ...(technicianFilter ? { assignedTechnicianId: technicianFilter } : {}),
      },
      include: {
        building: true,
        assignedTechnician: { select: { name: true } },
        activities: {
          include: { coolingTowerSystem: { select: { systemName: true } } },
        },
        addForCleaningJob: { include: { towers: true } },
        cleanForCleaningJob: { include: { towers: true } },
      },
      orderBy: [{ scheduledDate: "asc" }, { createdAt: "asc" }],
    }),
    typeof params.job === "string"
      ? db.cleaningJob.findFirst({
          where: {
            id: params.job,
            building: { customer: { organizationId: user.organizationId } },
          },
          include: {
            building: true,
            towers: { include: { coolingTowerSystem: true } },
            addVisit: { include: { assignedTechnician: true } },
            cleaningVisit: { include: { assignedTechnician: true } },
          },
        })
      : null,
  ]);

  const visitCards = visits.flatMap((visit) => {
    const job = visit.addForCleaningJob ?? visit.cleanForCleaningJob;
    const phase = visit.addForCleaningJob
      ? "ADD"
      : visit.cleanForCleaningJob
        ? "CLEAN"
        : "OTHER";
    const scheduledDate = dateOnly(visit.scheduledDate);
    const calendarDate =
      visit.status === "COMPLETED" && visit.performedDate
        ? dateOnly(visit.performedDate)
        : scheduledDate;
    const towers = job?.towers.map((tower) => tower.systemNameSnapshot) ?? [
      ...new Set(
        visit.activities.map((item) => item.coolingTowerSystem.systemName),
      ),
    ];
    const card = {
      id: visit.id,
      jobId: job?.id,
      phase,
      activity:
        phase === "ADD"
          ? "Chemical addition"
          : phase === "CLEAN"
            ? "Cleaning"
            : plainEnumLabel(
                visit.activities[0]?.activityType ?? "Scheduled visit",
              ),
      address: `${visit.building.streetAddress}, ${visit.building.city}, ${visit.building.state}`,
      building: visit.building.buildingName,
      towers,
      scheduledDate,
      calendarDate,
      technician: visit.assignedTechnician?.name,
      status: visit.status,
    } as const;
    if (phase !== "CLEAN" || !job) return [card];

    const completedByDate = new Map<string, string[]>();
    const completedTowerIds = new Set<string>();
    const names = new Map(
      job.towers.map((tower) => [
        tower.coolingTowerSystemId,
        tower.systemNameSnapshot,
      ]),
    );
    for (const activity of visit.activities) {
      if (activity.status !== "COMPLETED" || !activity.performedDate) continue;
      const name = names.get(activity.coolingTowerSystemId);
      if (!name || completedTowerIds.has(activity.coolingTowerSystemId))
        continue;
      completedTowerIds.add(activity.coolingTowerSystemId);
      const day = dateOnly(activity.performedDate);
      const completed = completedByDate.get(day);
      if (completed) completed.push(name);
      else completedByDate.set(day, [name]);
    }
    if (!completedByDate.size) return [card];

    const completedCards: (typeof card)[] = Array.from(
      completedByDate,
      ([day, completed]) => ({
        ...card,
        id: `${visit.id}:${day}`,
        towers: completed,
        calendarDate: day,
        status: "COMPLETED" as const,
      }),
    );
    const remaining = job.towers
      .filter((tower) => !completedTowerIds.has(tower.coolingTowerSystemId))
      .map((tower) => tower.systemNameSnapshot);
    if (remaining.length && visit.status !== "COMPLETED")
      completedCards.push({
        ...card,
        towers: remaining,
        calendarDate: scheduledDate,
      });
    return completedCards;
  });
  const visitsByDate = new Map<string, typeof visitCards>();
  for (const visit of visitCards) {
    const day = visit.calendarDate;
    if (
      day < bounds.start ||
      day >= bounds.endExclusive ||
      (typeFilter && visit.phase !== typeFilter) ||
      (statusFilter && visit.status !== statusFilter)
    )
      continue;
    const cards = visitsByDate.get(day);
    if (cards) cards.push(visit);
    else visitsByDate.set(day, [visit]);
  }
  const visitHref = (visit: (typeof visitCards)[number]) =>
    visit.jobId ? calendarHref({ job: visit.jobId }) : `/visits/${visit.id}`;
  const days: string[] = [];
  for (let day = bounds.start; day < bounds.endExclusive; day = addDays(day, 1))
    days.push(day);
  const selectedDay =
    typeof params.day === "string" && days.includes(params.day)
      ? params.day
      : null;
  const showNew = params.new === "1";
  const initialDate =
    typeof params.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.date)
      ? params.date
      : today;

  return (
    <>
      <PageHeader
        eyebrow="Planning"
        title="Calendar"
        description="See planned visits and recorded work. Select a date to see the full day."
      />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            className="btn"
            href={calendarHref({ month: moveMonth(month, -1), day: null })}
            aria-label="Previous month"
          >
            <ChevronLeft size={18} />
          </Link>
          <Link
            className="btn"
            href={calendarHref({ month: today.slice(0, 7), day: today })}
          >
            View today
          </Link>
          <Link
            className="btn"
            href={calendarHref({ month: moveMonth(month, 1), day: null })}
            aria-label="Next month"
          >
            <ChevronRight size={18} />
          </Link>
          <h2 className="ml-2 text-xl font-black sm:text-2xl">
            {monthTitle(month)}
          </h2>
        </div>
        <Link
          className="btn btn-primary"
          href={calendarHref({ new: "1", date: today })}
        >
          <Plus size={18} /> Schedule cleaning
        </Link>
      </div>

      <details className="panel mb-5 overflow-hidden">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 p-4 font-black text-sky-900">
          <span>Filter calendar</span>
          <span className="text-sm font-bold text-slate-600">
            {[
              typeFilter,
              buildingFilter,
              statusFilter,
              technicianFilter,
            ].filter(Boolean).length || "No"}{" "}
            active
          </span>
        </summary>
        <form className="grid gap-3 border-t border-slate-200 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <input type="hidden" name="month" value={month} />
          <select
            className="input"
            name="type"
            defaultValue={typeFilter}
            aria-label="Filter by visit type"
          >
            <option value="">All visit types</option>
            <option value="ADD">Chemical addition</option>
            <option value="CLEAN">Cleaning</option>
            <option value="OTHER">Other scheduled work</option>
          </select>
          <select
            className="input"
            name="building"
            defaultValue={buildingFilter}
            aria-label="Filter by building"
          >
            <option value="">All buildings</option>
            {buildings.map((building) => (
              <option key={building.id} value={building.id}>
                {building.buildingName}
              </option>
            ))}
          </select>
          <select
            className="input"
            name="status"
            defaultValue={statusFilter}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            <option value="PLANNED">Planned</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="COMPLETED">Completed</option>
            <option value="CANCELLED">Cancelled</option>
            <option value="MISSED">Missed</option>
          </select>
          <select
            className="input"
            name="technician"
            defaultValue={technicianFilter}
            aria-label="Filter by technician"
          >
            <option value="">All technicians</option>
            {technicians.map((technician) => (
              <option key={technician.id} value={technician.id}>
                {technician.name}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button className="btn flex-1">Apply</button>
            {(typeFilter ||
              buildingFilter ||
              statusFilter ||
              technicianFilter) && (
              <Link className="btn flex-1" href={`/calendar?month=${month}`}>
                Clear
              </Link>
            )}
          </div>
        </form>
      </details>

      <div className="hidden grid-cols-7 border-x border-t border-slate-300 bg-slate-100 text-center text-xs font-black uppercase tracking-wide text-slate-600 lg:grid">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => (
          <div
            key={name}
            className="border-r border-slate-300 p-2 last:border-r-0"
          >
            {name}
          </div>
        ))}
      </div>
      <section
        className="hidden grid-cols-7 border-l border-t border-slate-300 lg:grid"
        aria-label={`${monthTitle(month)} schedule`}
      >
        {days.map((day) => {
          const dayVisits = visitsByDate.get(day) ?? [];
          const inMonth = day.startsWith(month);
          return (
            <div
              key={day}
              className={`min-h-36 min-w-0 border-b border-r border-slate-300 p-2 ${inMonth ? "bg-white" : "bg-slate-100 text-slate-500"} ${day === today ? "ring-2 ring-inset ring-sky-500" : ""}`}
            >
              <div className="mb-2 flex items-center justify-between">
                <Link
                  href={calendarHref({ day })}
                  aria-label={`View ${formatDate(day)} schedule`}
                  className={`grid size-8 place-items-center rounded-full text-sm font-black ${day === today ? "bg-sky-600 text-white" : ""}`}
                >
                  {Number(day.slice(-2))}
                </Link>
                <Link
                  href={calendarHref({ new: "1", date: day })}
                  className="grid size-8 place-items-center rounded-lg text-slate-500 hover:bg-sky-100 hover:text-sky-900"
                  aria-label={`Schedule cleaning on ${formatDate(day)}`}
                >
                  <Plus size={16} />
                </Link>
              </div>
              <div className="space-y-1.5">
                {dayVisits.slice(0, 3).map((visit) => (
                  <CalendarVisitCard
                    key={visit.id}
                    visit={visit}
                    href={visitHref(visit)}
                    compact
                  />
                ))}
                {dayVisits.length > 3 && (
                  <Link
                    className="block rounded-lg bg-slate-100 p-2 text-center text-xs font-black"
                    href={calendarHref({ day })}
                  >
                    View all {dayVisits.length} visits
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </section>

      <section
        className="space-y-3 lg:hidden"
        aria-label={`${monthTitle(month)} agenda`}
      >
        {days
          .filter(
            (day) =>
              day.startsWith(month) && (visitsByDate.get(day)?.length ?? 0) > 0,
          )
          .map((day) => (
            <article key={day} className="panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-300 bg-slate-100 p-3">
                <h3 className="font-black">
                  <Link
                    className="underline underline-offset-4"
                    href={calendarHref({ day })}
                  >
                    {formatDate(day)}
                  </Link>
                </h3>
                <Link
                  className="btn min-h-10"
                  href={calendarHref({ new: "1", date: day })}
                >
                  Schedule work
                </Link>
              </div>
              <div className="divide-y divide-slate-200">
                {visitsByDate.get(day)!.map((visit) => (
                  <CalendarVisitCard
                    key={visit.id}
                    visit={visit}
                    href={visitHref(visit)}
                  />
                ))}
              </div>
            </article>
          ))}
        {days.every(
          (day) =>
            !day.startsWith(month) ||
            (visitsByDate.get(day)?.length ?? 0) === 0,
        ) && (
          <div className="panel p-6 text-center">
            <CalendarEmptyState
              month={month}
              scheduleHref={calendarHref({ new: "1", date: today })}
            />
          </div>
        )}
      </section>

      {selectedDay && !showNew && !selectedJob && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-3 sm:p-6">
          <div className="mx-auto max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-7">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <div className="label">Full day schedule</div>
                <h2 className="text-2xl font-black">
                  {formatDate(selectedDay)}
                </h2>
              </div>
              <Link
                className="btn"
                href={calendarHref({ day: null })}
                aria-label="Close day schedule"
              >
                <X size={18} aria-hidden /> Back to Calendar
              </Link>
            </div>
            <div className="space-y-3">
              <Link
                className="btn btn-primary"
                href={calendarHref({ new: "1", date: selectedDay })}
              >
                Schedule cleaning on this day
              </Link>
              {(visitsByDate.get(selectedDay) ?? []).map((visit) => (
                <CalendarVisitCard
                  key={visit.id}
                  visit={visit}
                  href={visitHref(visit)}
                />
              ))}
              {!visitsByDate.has(selectedDay) && (
                <p className="text-sm text-slate-600">
                  No visits match this day.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {(showNew || selectedJob) && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-3 sm:p-6">
          <div className="mx-auto max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-7">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <div className="label">
                  {showNew ? "New linked job" : "Linked cleaning job"}
                </div>
                <h2 className="mt-1 text-2xl font-black">
                  {showNew
                    ? "Schedule cleaning"
                    : selectedJob?.building.buildingName}
                </h2>
              </div>
              <Link
                href={calendarPath}
                className="btn"
                aria-label="Back to Calendar"
              >
                <X size={18} aria-hidden /> Back to Calendar
              </Link>
            </div>
            {typeof params.workflowNotice === "string" && (
              <p
                className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 font-bold text-emerald-950"
                role="status"
              >
                {params.workflowNotice}
              </p>
            )}
            {showNew ? (
              <CleaningJobForm
                returnTo={calendarPath}
                buildings={buildings.map((building) => ({
                  id: building.id,
                  name: building.buildingName,
                  address: `${building.streetAddress}, ${building.city}, ${building.state}`,
                  towers: building.systems.map((tower) => ({
                    id: tower.id,
                    name: tower.systemName,
                  })),
                }))}
                technicians={technicians}
                initialDate={initialDate}
                initialBuildingId={
                  typeof params.buildingId === "string"
                    ? params.buildingId
                    : undefined
                }
                initialTowerId={
                  typeof params.towerId === "string"
                    ? params.towerId
                    : undefined
                }
              />
            ) : (
              selectedJob && (
                <CalendarJobDetails
                  job={selectedJob}
                  returnTo={calendarPath}
                  technicians={technicians}
                />
              )
            )}
          </div>
        </div>
      )}
    </>
  );
}

function CalendarEmptyState({
  month,
  scheduleHref,
}: {
  month: string;
  scheduleHref: string;
}) {
  return (
    <>
      <div className="font-black">
        No visits scheduled for {monthTitle(month)}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        Choose Schedule cleaning to add linked chemical addition and cleaning
        visits.
      </p>
      <Link className="btn btn-primary mt-4" href={scheduleHref}>
        Schedule cleaning
      </Link>
    </>
  );
}
