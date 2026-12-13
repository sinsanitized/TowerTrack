import { WorkActionIcon } from "@/components/work-action-icon";
import type { Prisma } from "@prisma/client";
import {
  cancelCleaningJobAction,
  completeAddVisitAction,
  completeCleaningTowerAction,
  completeCleaningTowersAction,
} from "@/app/actions/scheduling";
import { visitStatusColor } from "@/lib/visit-status";
import { StatusBadge } from "@/components/status-badge";
import { CleaningJobEditForm } from "@/components/cleaning-job-form";
import { cleaningGapMessage } from "@/lib/cleaning-schedule";
import { dateOnly, formatDate, todayDateOnly } from "@/lib/date";
import { plainEnumLabel } from "@/lib/labels";

type CalendarCleaningJob = Prisma.CleaningJobGetPayload<{
  include: {
    building: true;
    towers: { include: { coolingTowerSystem: true } };
    addVisit: { include: { assignedTechnician: true } };
    cleaningVisit: { include: { assignedTechnician: true } };
  };
}>;

export function CalendarJobDetails({
  job,
  returnTo,
  technicians,
}: {
  job: CalendarCleaningJob;
  returnTo: string;
  technicians: { id: string; name: string }[];
}) {
  const addDate = dateOnly(job.addVisit.scheduledDate);
  const cleanDate = dateOnly(job.cleaningVisit.scheduledDate);
  const warning = cleaningGapMessage(addDate, cleanDate);
  const incompleteTowers = job.towers.filter(
    (tower) => !tower.completedByServiceEventId,
  );

  const recordedCount = job.towers.length - incompleteTowers.length;
  const additionComplete = job.addVisit.status === "COMPLETED";
  const additionOpen = !additionComplete && job.addVisit.status !== "CANCELLED";
  const cleaningOpen =
    incompleteTowers.length > 0 && job.cleaningVisit.status !== "CANCELLED";

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 p-4">
        <div className="font-black">
          {job.building.streetAddress}, {job.building.city},{" "}
          {job.building.state}
        </div>
        <div className="mt-2 text-sm text-slate-600">
          {job.scopeMode === "ALL_TOWERS"
            ? "All towers saved with this job"
            : "Selected towers"}
          : {job.towers.map((tower) => tower.systemNameSnapshot).join(", ")}
        </div>
      </div>
      {additionOpen || cleaningOpen ? (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-blue-950">
          <p className="font-bold">
            {additionOpen
              ? "Next: record the date chemicals were added. Confirm circulation before cleaning."
              : recordedCount > 0
                ? "Next: record cleaning for the remaining towers when it’s finished."
                : additionComplete
                  ? "Chemical addition recorded. Next: record cleaning when it’s finished."
                  : "Next: record cleaning when it’s finished."}
          </p>
          {cleaningOpen && recordedCount > 0 && (
            <div className="mt-2 text-sm" role="status">
              <p className="font-bold">
                {recordedCount} of {job.towers.length} towers recorded
              </p>
              <p className="mt-1">
                Still to record:{" "}
                {incompleteTowers
                  .map((tower) => tower.systemNameSnapshot)
                  .join(", ")}
              </p>
            </div>
          )}
        </div>
      ) : job.cleaningVisit.status === "COMPLETED" ? (
        <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 font-bold text-emerald-950">
          Cleaning recorded for all towers in this job.
        </p>
      ) : null}
      {warning && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-sm font-bold text-amber-950">
          Review timing: {warning}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="label flex items-center gap-2">
            <WorkActionIcon action="CHEMICAL_ADDITION" />
            Chemical addition
          </div>
          <div className="text-lg font-black">
            Planned: {formatDate(addDate)}
          </div>
          {job.addVisit.performedDate && (
            <div className="mt-1 text-sm font-bold">
              Actual: {formatDate(job.addVisit.performedDate)}
            </div>
          )}
          <div className="mt-2">
            <StatusBadge
              color={visitStatusColor(job.addVisit.status)}
              label={`Status: ${plainEnumLabel(job.addVisit.status)}`}
            />
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="label flex items-center gap-2">
            <WorkActionIcon action="CLEANING_COMPLETED" />
            Cleaning
          </div>
          <div className="text-lg font-black">
            Planned: {formatDate(cleanDate)}
          </div>
          {job.cleaningVisit.performedDate && (
            <div className="mt-1 text-sm font-bold">
              Actual: {formatDate(job.cleaningVisit.performedDate)}
            </div>
          )}
          <div className="mt-2">
            <StatusBadge
              color={visitStatusColor(job.cleaningVisit.status)}
              label={`Status: ${plainEnumLabel(job.cleaningVisit.status)}`}
            />
          </div>
        </div>
      </div>
      {job.notes && (
        <div>
          <div className="label">Notes</div>
          <p className="mt-1 whitespace-pre-wrap">{job.notes}</p>
        </div>
      )}
      {additionOpen && (
        <form action={completeAddVisitAction} className="entry-form space-y-2">
          <input type="hidden" name="jobId" value={job.id} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <label className="block">
            <span className="label">Actual chemical addition date</span>
            <input
              className="field mt-1 w-full"
              type="date"
              name="completionDate"
              max={todayDateOnly()}
              required
            />
          </label>
          <button className="btn btn-primary w-full">
            <WorkActionIcon action="CHEMICAL_ADDITION" />
            Record chemical addition
          </button>
          <p className="mt-1 text-xs text-slate-600">
            This completes only chemical addition. It does not complete cleaning
            or change compliance history.
          </p>
        </form>
      )}
      <div>
        {cleaningOpen && (
          <h3 className="font-black">Record completed cleaning</h3>
        )}
        {incompleteTowers.length > 1 && (
          <form
            action={completeCleaningTowersAction}
            className="entry-form mt-2 space-y-3 rounded-xl border border-slate-300 p-4"
          >
            <input type="hidden" name="jobId" value={job.id} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <fieldset>
              <legend className="font-black">Which towers were cleaned?</legend>
              <p className="mt-1 text-sm text-slate-600">
                Select only work that was actually completed.
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {incompleteTowers.map((tower) => (
                  <label
                    key={tower.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-300 px-3 font-bold"
                  >
                    <input
                      className="size-5"
                      type="checkbox"
                      name="systemIds"
                      value={tower.coolingTowerSystemId}
                    />
                    {tower.systemNameSnapshot}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block">
              <span className="label">Actual cleaning date</span>
              <input
                className="field mt-1 w-full"
                type="date"
                name="completionDate"
                max={todayDateOnly()}
                required
              />
            </label>
            <button
              className={`btn w-full ${additionOpen ? "" : "btn-primary"}`}
            >
              Record selected cleanings
            </button>
          </form>
        )}
        <div className="mt-2 grid gap-2">
          {job.towers.map((tower) =>
            tower.completedByServiceEventId ? (
              <div
                key={tower.id}
                className="flex min-h-11 items-center justify-between rounded-lg border border-emerald-300 bg-emerald-50 px-3 font-bold text-emerald-950"
              >
                <span>{tower.systemNameSnapshot}</span>
                <span>Cleaning recorded ✓</span>
              </div>
            ) : incompleteTowers.length === 1 ? (
              <form
                key={tower.id}
                action={completeCleaningTowerAction}
                className="entry-form flex flex-wrap items-end gap-2 rounded-lg border border-slate-300 p-3"
              >
                <input type="hidden" name="jobId" value={job.id} />
                <input type="hidden" name="returnTo" value={returnTo} />
                <input
                  type="hidden"
                  name="systemId"
                  value={tower.coolingTowerSystemId}
                />
                <label className="min-w-44 grow">
                  <span className="label">
                    Actual cleaning date for {tower.systemNameSnapshot}
                  </span>
                  <input
                    className="field mt-1 w-full"
                    type="date"
                    name="completionDate"
                    max={todayDateOnly()}
                    required
                  />
                </label>
                <button className={`btn ${additionOpen ? "" : "btn-primary"}`}>
                  <WorkActionIcon action="CLEANING_COMPLETED" />
                  Record cleaning
                </button>
              </form>
            ) : null,
          )}
        </div>
      </div>
      <details className="rounded-xl border border-slate-300 p-4">
        <summary className="cursor-pointer font-black">Edit schedule</summary>
        <div className="mt-4">
          <CleaningJobEditForm
            jobId={job.id}
            returnTo={returnTo}
            initialAddDate={addDate}
            initialCleaningDate={cleanDate}
            initialTechnicianId={job.addVisit.assignedTechnicianId ?? undefined}
            initialNotes={job.notes ?? undefined}
            technicians={technicians}
          />
        </div>
      </details>
      <details className="rounded-xl border border-red-300 p-4">
        <summary className="cursor-pointer font-black text-red-800">
          Cancel visit
        </summary>
        <form action={cancelCleaningJobAction} className="mt-3 space-y-3">
          <input type="hidden" name="jobId" value={job.id} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <label className="label">What should be cancelled?</label>
          <select className="input w-full" name="cancel" required>
            <option value="BOTH">Cancel chemical addition and cleaning</option>
            <option value="ADD_ONLY">
              Cancel chemical addition; keep cleaning
            </option>
            <option value="CLEAN_ONLY">
              Keep chemical addition; cancel cleaning
            </option>
          </select>
          <textarea
            className="input min-h-20 w-full"
            name="reason"
            minLength={8}
            required
            placeholder="Reason for cancellation"
          />
          <button className="btn border-red-400 text-red-800">
            Confirm cancellation choice
          </button>
        </form>
      </details>
    </div>
  );
}
