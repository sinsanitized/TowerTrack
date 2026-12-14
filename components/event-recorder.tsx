"use client";

import { workflowDestination } from "@/lib/workflow-context";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { recordServiceEventAction } from "@/app/actions/service-events";
import {
  previewEventImpact,
  type OpenSampleObligationForImpact,
  type RegulatoryEventType,
} from "@/lib/obligation-engine";
import {
  missingRulesForDateMessage,
  ruleConfigForPreviewDate,
  type RulePreviewPeriod,
} from "@/lib/compliance-projection/rules";
import { ComplianceDate, ComplianceWindow } from "@/components/compliance-date";
import { LegionellaResultInput } from "@/components/legionella-result-input";
import { plainEnumLabel, requirementLabel } from "@/lib/labels";
import { formatOperationalDate } from "@/lib/date";
import { buttonClass } from "@/lib/button-variants";
import { SubmitButton } from "@/components/submit-button";
import type { SampleChoice } from "@/lib/sample-choices";
import {
  canRecordExternalLegionella,
  type ServiceResponsibility,
} from "@/lib/service-responsibility";
import type { EventEntryContext } from "@/components/event-recorder-drawer";
import { isResampleObligation } from "@/lib/event-entry-intent";
import { WorkActionIcon } from "@/components/work-action-icon";
import { EventTypePicker } from "@/components/event-type-picker";

const emergencyTypes = [
  ["Power failure", "POWER_FAILURE"],
  ["Biocide feed loss", "BIOCIDE_LOSS"],
  ["Conductivity control failure", "CONDUCTIVITY_CONTROL_FAILURE"],
  ["DOH-directed sample", "DOH_DIRECTED_SAMPLE"],
  ["Other DOH condition", "OTHER_DOH_CONDITION"],
  ["Manual possible-risk event", "MANUAL_RISK_EVENT"],
] as const;

export function EventRecorder({
  systemId,
  defaultDate,
  rulePeriods,
  samplesAwaitingResults,
  initialSampleEventId,
  initialEventType,
  canConfirmOwnerManaged = false,
  openSampleObligations = [],
  legionellaResponsibility,
  bacteriologicalResponsibility,
  legionellaVendorName,
  onCancel,
  returnTo,
  intentContext,
}: {
  systemId: string;
  defaultDate: string;
  rulePeriods: RulePreviewPeriod[];
  samplesAwaitingResults: SampleChoice[];
  initialSampleEventId?: string;
  initialEventType?: RegulatoryEventType;
  canConfirmOwnerManaged?: boolean;
  openSampleObligations?: OpenSampleObligationForImpact[];
  legionellaResponsibility: ServiceResponsibility | null;
  bacteriologicalResponsibility: ServiceResponsibility | null;
  legionellaVendorName?: string | null;
  onCancel?: () => void;
  returnTo?: string;
  intentContext?: EventEntryContext;
}) {
  const [ready, setReady] = useState(false);
  const [submissionId, setSubmissionId] = useState("");
  const [eventSelected, setEventSelected] = useState(
    Boolean(initialSampleEventId || initialEventType),
  );
  const [eventType, setEventType] = useState<string>(
    initialSampleEventId
      ? "LEGIONELLA_RESULT_RECEIVED"
      : (initialEventType ?? "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED"),
  );
  const [eventDate, setEventDate] = useState("");
  const ruleConfig = ruleConfigForPreviewDate(
    rulePeriods,
    eventDate || defaultDate,
  );
  const responseTimings = ruleConfig?.responseTimings;
  const [cfuPerMl, setCfuPerMl] = useState("");
  const [sampleEventId, setSampleEventId] = useState(
    initialSampleEventId ?? "",
  );
  const fixedSample = initialSampleEventId
    ? samplesAwaitingResults.find(
        (sample) => sample.id === initialSampleEventId,
      )
    : samplesAwaitingResults.length === 1
      ? samplesAwaitingResults[0]
      : undefined;
  const selectedSample = samplesAwaitingResults.find(
    (sample) => sample.id === sampleEventId,
  );
  const directedEntry = Boolean(
    initialSampleEventId || initialEventType || intentContext,
  );
  const advanceAfterSelection = useRef(false);
  useEffect(() => {
    const random = window.crypto.getRandomValues(new Uint32Array(4));
    setSubmissionId(
      Array.from(random, (part) => part.toString(16).padStart(8, "0")).join(""),
    );
    setReady(true);
  }, []);
  useEffect(() => {
    if (!eventSelected || !advanceAfterSelection.current) return;
    advanceAfterSelection.current = false;
    window.requestAnimationFrame(() => {
      const details = document.getElementById("event-details");
      details?.scrollIntoView({ behavior: "smooth", block: "start" });
      details
        ?.querySelector<HTMLElement>("[data-event-primary-field]")
        ?.focus({ preventScroll: true });
    });
  }, [eventSelected, eventType]);
  const isResult = [
    "LEGIONELLA_RESULT_RECEIVED",
    "WEEKLY_BIOLOGICAL_INDICATOR_RESULT",
  ].includes(eventType);
  const isEmergency = emergencyTypes.some(([, value]) => value === eventType);
  const isHyper = eventType === "SUMMERTIME_HYPERHALOGENATION";
  const isCleaning = [
    "CLEANING_COMPLETED",
    "STARTUP_CLEANING_DISINFECTION",
  ].includes(eventType);
  const isRemediation = [
    "HIGH_LEGIONELLA_DISINFECTION",
    "FULL_REMEDIATION",
  ].includes(eventType);
  const recordDateLabel =
    eventType === "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED" ||
    eventType === "BACTERIOLOGICAL_SAMPLE_COLLECTED"
      ? "Sample collection date"
      : eventType === "LEGIONELLA_RESULT_RECEIVED"
        ? "Date you received the lab result"
        : eventType === "QUARTERLY_INSPECTION_COMPLETED"
          ? "Inspection completion date"
          : isCleaning
            ? "Cleaning completion date"
            : isRemediation
              ? "Disinfection completion date"
              : isHyper
                ? "Date performed"
                : "Completion date";
  const saveLabel =
    eventType === "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED" ||
    eventType === "BACTERIOLOGICAL_SAMPLE_COLLECTED"
      ? "Save sample"
      : eventType === "LEGIONELLA_RESULT_RECEIVED"
        ? "Save laboratory result"
        : eventType === "QUARTERLY_INSPECTION_COMPLETED"
          ? "Save inspection"
          : isCleaning
            ? "Save cleaning"
            : isRemediation || isHyper
              ? "Save treatment"
              : "Save completed work";
  const returnLabel = workflowDestination(returnTo);
  const primarySaveLabel =
    returnLabel === "Sample results" &&
    eventType === "LEGIONELLA_RESULT_RECEIVED"
      ? "Save result and continue"
      : saveLabel;
  const externalLegionella = canRecordExternalLegionella(
    legionellaResponsibility,
  );
  const preview = useMemo(() => {
    if (!eventDate) return { impact: null, error: null };
    if (!ruleConfig) return { impact: null, error: missingRulesForDateMessage };
    if (isResult && cfuPerMl === "") return { impact: null, error: null };
    try {
      return {
        impact: previewEventImpact({
          proposedEvent: {
            id: "preview",
            type: eventType as RegulatoryEventType,
            date: eventDate,
            timestamp: null,
            cfuPerMl: isResult ? Number(cfuPerMl) : null,
            residualRestoredWithin3Days: null,
          },
          ruleConfig,
          openSampleObligations,
          performedByResponsibility:
            externalLegionella &&
            [
              "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
              "LEGIONELLA_RESULT_RECEIVED",
            ].includes(eventType)
              ? (legionellaResponsibility ?? undefined)
              : "OUR_COMPANY",
        }),
        error: null,
      };
    } catch (error) {
      return {
        impact: null,
        error:
          error instanceof Error
            ? error.message
            : "The compliance impact could not be calculated.",
      };
    }
  }, [
    cfuPerMl,
    eventDate,
    eventType,
    isResult,
    openSampleObligations,
    ruleConfig,
    externalLegionella,
    legionellaResponsibility,
  ]);
  const projectedObligations = preview.impact ? preview.impact.generated : [];
  const selectEvent = (value: string) => {
    if (
      value === "LEGIONELLA_RESULT_RECEIVED" &&
      !samplesAwaitingResults.length
    )
      return;
    advanceAfterSelection.current = true;
    setEventType(value);
    setEventSelected(true);
  };
  return (
    <div id="record-event" className="scroll-mt-6">
      {!intentContext && !eventSelected && (
        <EventTypePicker
          ready={ready}
          hasPendingResults={samplesAwaitingResults.length > 0}
          canConfirmOwnerManaged={canConfirmOwnerManaged}
          externalLegionella={externalLegionella}
          legionellaResponsibility={legionellaResponsibility}
          bacteriologicalResponsibility={bacteriologicalResponsibility}
          onSelect={selectEvent}
        />
      )}
      {!intentContext && eventSelected && (
        <section className="panel flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="label">Selected work</div>
            <p className="mt-1 font-black">{plainEnumLabel(eventType)}</p>
          </div>
          <button
            className={buttonClass("secondary")}
            type="button"
            onClick={() => setEventSelected(false)}
          >
            Change work
          </button>
        </section>
      )}
      {eventSelected && (
        <form
          id="event-details"
          action={recordServiceEventAction}
          className={`entry-form panel grid min-w-0 gap-x-4 gap-y-5 p-4 sm:grid-cols-2 ${intentContext ? "" : "mt-4"}`}
        >
          <div className="border-b border-slate-200 pb-4 sm:col-span-2">
            <div className="label">Enter the details</div>
            <h3 className="mt-1 flex items-center gap-2 text-xl font-black">
              <WorkActionIcon action={eventType} />
              {intentContext &&
              isResampleObligation(intentContext.obligationType)
                ? "Record Legionella resample"
                : isCleaning
                  ? "Record cleaning"
                  : `Record ${plainEnumLabel(eventType)}`}
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              Complete the required fields, then review what will change before
              saving.
            </p>
          </div>
          <input type="hidden" name="systemId" value={systemId} />
          <input type="hidden" name="submissionId" value={submissionId} />
          {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
          <input type="hidden" name="eventType" value={eventType} />
          {eventType === "LEGIONELLA_RESULT_RECEIVED" && (
            <>
              {fixedSample ? (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-950 sm:col-span-2">
                  <input
                    type="hidden"
                    name="sampleEventId"
                    value={fixedSample.id}
                  />
                  <div className="label">Sample tested</div>
                  <div className="mt-1 font-black">
                    Collected {formatOperationalDate(fixedSample.date)}
                  </div>
                  {fixedSample.label && (
                    <div className="mt-1 text-sm">{fixedSample.label}</div>
                  )}
                </div>
              ) : (
                <label className="min-w-0 sm:col-span-2">
                  <span className="label">Sample tested · Required</span>
                  <select
                    className="field mt-1"
                    name="sampleEventId"
                    data-recorder-autofocus={directedEntry ? "true" : undefined}
                    data-event-primary-field
                    required
                    value={sampleEventId}
                    onChange={(event) => setSampleEventId(event.target.value)}
                  >
                    <option value="" disabled>
                      Choose the sample on the report
                    </option>
                    {samplesAwaitingResults.map((sample) => (
                      <option key={sample.id} value={sample.id}>
                        Collected {formatOperationalDate(sample.date)}
                        {sample.label ? ` · ${sample.label}` : ""}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-sm text-slate-600">
                    {selectedSample?.context ||
                      "Match the collection date and details to the lab report."}
                  </span>
                </label>
              )}
            </>
          )}
          <label className="sm:col-span-2 sm:max-w-sm">
            <span className="label">{recordDateLabel} · Required</span>
            <input
              className="field mt-2 font-bold"
              name="eventDate"
              type="date"
              data-recorder-autofocus={
                directedEntry &&
                (eventType !== "LEGIONELLA_RESULT_RECEIVED" || fixedSample)
                  ? "true"
                  : undefined
              }
              data-event-primary-field={
                eventType !== "LEGIONELLA_RESULT_RECEIVED" ||
                Boolean(fixedSample)
                  ? true
                  : undefined
              }
              max={defaultDate}
              required
              value={eventDate}
              onChange={(event) => setEventDate(event.target.value)}
            />
            <span className="mt-1 block text-sm text-slate-600">
              {eventType === "LEGIONELLA_RESULT_RECEIVED"
                ? "Use the day you received the result from the lab. The collection date is shown above with the sample."
                : "Use the date from the field record."}
            </span>
          </label>
          {intentContext && (
            <>
              <input
                type="hidden"
                name="obligationId"
                value={intentContext.obligationId}
              />
              {intentContext.triggerEventId && (
                <input
                  type="hidden"
                  name="triggeringEventId"
                  value={intentContext.triggerEventId}
                />
              )}
              {intentContext.triggeringSampleId && (
                <input
                  type="hidden"
                  name="triggeringSampleId"
                  value={intentContext.triggeringSampleId}
                />
              )}
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-blue-950 sm:col-span-2">
                <div className="font-black">
                  {plainEnumLabel(intentContext.obligationType)}
                </div>
                <p className="mt-1 text-sm">
                  Confirm that the actual date above falls within the valid
                  dates shown here.
                </p>
                <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  {(intentContext.targetStart || intentContext.targetEnd) && (
                    <span>
                      <strong>Service window:</strong>{" "}
                      <ComplianceWindow
                        start={intentContext.targetStart}
                        end={intentContext.targetEnd}
                      />
                    </span>
                  )}
                  {intentContext.latest && (
                    <span>
                      <strong>Deadline:</strong>{" "}
                      <ComplianceDate value={intentContext.latest} />
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
          <input
            type="hidden"
            name="performedByResponsibility"
            value={
              externalLegionella &&
              [
                "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
                "LEGIONELLA_RESULT_RECEIVED",
              ].includes(eventType)
                ? legionellaResponsibility!
                : "OUR_COMPANY"
            }
          />
          {externalLegionella &&
            [
              "ROUTINE_LEGIONELLA_SAMPLE_COLLECTED",
              "LEGIONELLA_RESULT_RECEIVED",
            ].includes(eventType) && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                <div className="font-black">Externally completed</div>
                <div className="mt-1 text-sm text-slate-600">
                  Performed by another vendor; date supplied to our office.
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label>
                    <span className="label">Provider name (optional)</span>
                    <input
                      className="field mt-1"
                      name="externalProviderName"
                      defaultValue={legionellaVendorName ?? ""}
                    />
                  </label>
                  <label>
                    <span className="label">Source or document (optional)</span>
                    <input
                      className="field mt-1"
                      name="externalSource"
                      placeholder="Lab report, email, chain of custody"
                    />
                  </label>
                </div>
              </div>
            )}
          {isHyper && (
            <p className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm font-bold text-blue-950 sm:col-span-2">
              Record the date the summertime hyperhalogenation was completed.
              Treatment details are maintained on the separate service form.
            </p>
          )}
          {eventType === "BACTERIOLOGICAL_SAMPLE_COLLECTED" && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950 sm:col-span-2">
              <div className="font-black">
                Owner-managed cooling-tower culture
              </div>
              <p className="mt-1">
                Confirm a documented heterotrophic bacterial culture performed
                by the owner or external provider. This is not potable-water
                testing and does not satisfy a Legionella culture obligation.
              </p>
            </div>
          )}
          {isEmergency && (
            <label>
              <span className="label">Emergency trigger</span>
              <select
                className="field mt-1"
                value={eventType}
                onChange={(event) => setEventType(event.target.value)}
              >
                {emergencyTypes.map(([label, value]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {eventType === "WEEKLY_BIOLOGICAL_INDICATOR_RESULT" && (
            <label>
              <span className="label">Result (CFU/mL)</span>
              <input
                className="field mt-1"
                name="cfuPerMl"
                type="number"
                min="0"
                step="any"
                required
                value={cfuPerMl}
                onChange={(event) => setCfuPerMl(event.target.value)}
              />
            </label>
          )}
          {eventType === "LEGIONELLA_RESULT_RECEIVED" && (
            <LegionellaResultInput value={cfuPerMl} onChange={setCfuPerMl} />
          )}
          {eventType === "WEEKLY_BIOLOGICAL_INDICATOR_RESULT" && (
            <label className="sm:col-span-2">
              <span className="label">Residual outcome after 3 days</span>
              <select
                className="field mt-1"
                name="residualOutcome"
                defaultValue="UNKNOWN"
              >
                <option value="UNKNOWN">
                  Still monitoring / not yet known
                </option>
                <option value="RESTORED">Restored for at least 24 hours</option>
                <option value="NOT_RESTORED">Not restored within 3 days</option>
              </select>
            </label>
          )}
          {isRemediation && (
            <fieldset className="sm:col-span-2">
              <legend className="label">
                What work was completed? · Required
              </legend>
              <p className="mt-1 text-sm text-slate-700">
                Choose the statement that matches the signed service record.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <button
                  className={buttonClass(
                    eventType === "HIGH_LEGIONELLA_DISINFECTION"
                      ? "primary"
                      : "secondary",
                    "min-h-16 justify-start whitespace-normal text-left",
                  )}
                  type="button"
                  aria-pressed={eventType === "HIGH_LEGIONELLA_DISINFECTION"}
                  onClick={() => setEventType("HIGH_LEGIONELLA_DISINFECTION")}
                >
                  <span>
                    Biocide was adjusted or changed; tower was not fully
                    drained, cleaned, and flushed
                    {eventType === "HIGH_LEGIONELLA_DISINFECTION" && (
                      <span className="mt-2 flex items-center gap-2 font-black">
                        <CheckCircle2 size={18} aria-hidden /> Selected
                      </span>
                    )}
                  </span>
                </button>
                <button
                  className={buttonClass(
                    eventType === "FULL_REMEDIATION" ? "primary" : "secondary",
                    "min-h-16 justify-start whitespace-normal text-left",
                  )}
                  type="button"
                  aria-pressed={eventType === "FULL_REMEDIATION"}
                  onClick={() => setEventType("FULL_REMEDIATION")}
                >
                  <span>
                    Tower was drained, physically cleaned, and flushed
                    {eventType === "FULL_REMEDIATION" && (
                      <span className="mt-2 flex items-center gap-2 font-black">
                        <CheckCircle2 size={18} aria-hidden /> Selected
                      </span>
                    )}
                  </span>
                </button>
              </div>
            </fieldset>
          )}
          {isRemediation && (
            <div
              className={`rounded-xl border p-4 text-sm ${
                eventType === "FULL_REMEDIATION"
                  ? "border-red-200 bg-red-50 text-red-950"
                  : "border-amber-200 bg-amber-50 text-amber-950"
              } sm:col-span-2`}
              aria-live="polite"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 shrink-0" size={19} />
                {eventType === "FULL_REMEDIATION" ? (
                  <div>
                    <h3 className="font-black">
                      Full remediation — complete physical tower treatment
                    </h3>
                    <p className="mt-1">
                      Use when the tower was hyperhalogenated, drained,
                      physically cleaned, and flushed. This is the Level 4
                      response or may be required by a specific NYC DOH order.
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 font-bold">
                      <li>
                        Increase biocide within{" "}
                        {responseTimings?.correctiveActionHours} hours and
                        complete full remediation within{" "}
                        {responseTimings?.level4RemediationHours} hours.
                      </li>
                      <li>
                        Notify NYC DOH within{" "}
                        {responseTimings?.level4NotificationHours} hours for a
                        Level 4 result.
                      </li>
                      <li>
                        Collect the Legionella retest on day{" "}
                        {responseTimings?.retestMinimumDays}–
                        {responseTimings?.retestMaximumDays}.
                      </li>
                    </ul>
                  </div>
                ) : (
                  <div>
                    <h3 className="font-black">
                      Corrective disinfection — chemical treatment response
                    </h3>
                    <p className="mt-1">
                      Use when the response was to increase the biocide
                      concentration or change biocide. This is generally the
                      Level 2 or Level 3 response; Level 3 also requires
                      evaluating whether cleaning and further disinfection are
                      needed.
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 font-bold">
                      <li>
                        Complete the biocide response within{" "}
                        {responseTimings?.correctiveActionHours} hours.
                      </li>
                      <li>
                        Do not select this if the tower was also
                        hyperhalogenated, drained, physically cleaned, and
                        flushed.
                      </li>
                      <li>
                        Collect the Legionella retest on day{" "}
                        {responseTimings?.retestMinimumDays}–
                        {responseTimings?.retestMaximumDays}.
                      </li>
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}
          {isCleaning && (
            <fieldset className="sm:col-span-2">
              <legend className="label">Cleaning type · Required</legend>
              <p className="mt-1 text-sm text-slate-600">
                Choose the description that matches the service record.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {[
                  [
                    "CLEANING_COMPLETED",
                    "Routine cleaning",
                    "Cleaning completed during normal operation.",
                  ],
                  [
                    "STARTUP_CLEANING_DISINFECTION",
                    "Startup cleaning and disinfection",
                    "Cleaning completed before the tower starts operating.",
                  ],
                ].map(([value, label, description]) => (
                  <label
                    key={value}
                    className={`cursor-pointer rounded-xl border-2 p-4 ${
                      eventType === value
                        ? "border-emerald-800 bg-emerald-50"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <span className="flex items-start gap-3">
                      <input
                        className="mt-1 size-5 accent-emerald-800"
                        type="radio"
                        name="cleaningTypeChoice"
                        value={value}
                        checked={eventType === value}
                        onChange={() => setEventType(value)}
                      />
                      <span>
                        <span className="block font-black">{label}</span>
                        <span className="mt-1 block text-sm text-slate-600">
                          {description}
                        </span>
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {!isHyper && (
            <details className="rounded-lg border border-slate-200 p-3 sm:col-span-2">
              <summary className="cursor-pointer text-base font-bold text-slate-900">
                Add notes (optional)
              </summary>
              <label className="mt-3 block">
                <span className="label">Notes</span>
                <input
                  className="field mt-1"
                  name="notes"
                  placeholder="Condition, source record, or field context"
                />
              </label>
            </details>
          )}
          {preview.error && (
            <p
              className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-bold text-red-950 sm:col-span-2"
              role="alert"
            >
              {preview.error}
            </p>
          )}
          <details className="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
            <summary className="cursor-pointer font-black" aria-live="polite">
              {preview.error
                ? "Before saving — fix the issue above"
                : !eventDate
                  ? "Before saving — enter the date"
                  : isResult && cfuPerMl === ""
                    ? "Before saving — enter the laboratory result"
                    : projectedObligations.length
                      ? `Before saving — adds ${projectedObligations.length} follow-up ${projectedObligations.length === 1 ? "requirement" : "requirements"}`
                      : "Before saving — updates records and deadlines"}
            </summary>
            <div className="mt-3 border-t border-blue-200 pt-3">
              {preview.error ? (
                <p className="text-sm font-bold">
                  Correct the validation issue above before saving.
                </p>
              ) : !eventDate ? (
                <p className="text-sm font-bold">
                  Select an event date to preview the compliance impact.
                </p>
              ) : isResult && cfuPerMl === "" ? (
                <p className="text-sm font-bold">
                  Compliance impact cannot be calculated until the CFU/mL result
                  is entered.
                </p>
              ) : preview.impact ? (
                <div className="space-y-3">
                  <p className="text-sm font-bold">
                    Saving will update this tower&apos;s history and compliance
                    dates
                    {projectedObligations.length
                      ? ` and create ${projectedObligations.length} follow-up ${projectedObligations.length === 1 ? "requirement" : "requirements"}`
                      : ""}
                    .
                  </p>
                  {(preview.impact.messages.length > 0 ||
                    projectedObligations.length > 0) && (
                    <details className="rounded-lg border border-blue-200 bg-white p-3">
                      <summary className="cursor-pointer font-black text-blue-900">
                        View detailed compliance changes
                      </summary>
                      {preview.impact.messages.length > 0 && (
                        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm font-bold">
                          {preview.impact.messages.map((message) => (
                            <li key={message}>{message}</li>
                          ))}
                        </ul>
                      )}
                      {projectedObligations.length > 0 && (
                        <div className="mt-3 grid gap-3 lg:grid-cols-2">
                          {projectedObligations.map((obligation) => (
                            <article
                              key={`${obligation.obligationType}-${obligation.latestDueDate}`}
                              className="rounded-lg border border-blue-200 bg-blue-50 p-3"
                            >
                              <div className="font-black">
                                Creates{" "}
                                {requirementLabel(obligation.obligationType)}
                              </div>
                              <p className="mt-1 text-sm text-slate-600">
                                {obligation.reason}
                              </p>
                              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                <ComplianceWindow
                                  start={
                                    obligation.targetStartDate ??
                                    obligation.earliestDueDate
                                  }
                                  end={
                                    obligation.targetEndDate ??
                                    obligation.latestDueDate
                                  }
                                />
                                <ComplianceDate
                                  value={obligation.latestDueDate}
                                  label="Compliance deadline"
                                  deadline
                                  empty={
                                    obligation.priority === "EMERGENCY"
                                      ? "Immediate / follow MPP"
                                      : "No fixed deadline"
                                  }
                                />
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </details>
                  )}
                </div>
              ) : (
                <p className="text-sm font-bold">
                  No new dated obligation is predicted from this event. Saving
                  it still updates the audit history and recalculates
                  compliance.
                </p>
              )}
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-bold text-blue-900">
                  How TowerTrack calculated this
                </summary>
                <p className="mt-2 text-blue-800">
                  This preview uses the rules configured for the entered date.
                  Final requirements are generated only after the record is
                  saved.
                </p>
              </details>
            </div>
          </details>
          <div className="sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-col gap-2 border-t border-slate-300 bg-white p-3 shadow-[0_-8px_20px_rgba(15,23,42,0.08)] sm:col-span-2 sm:flex-row sm:items-center sm:justify-end">
            {returnLabel && (
              <span className="mr-auto text-center text-sm font-bold text-slate-600 sm:text-left">
                After saving, you’ll return to {returnLabel}.
              </span>
            )}
            {onCancel && (
              <button
                className={buttonClass(
                  "secondary",
                  "min-h-11 w-full sm:w-auto",
                )}
                type="button"
                onClick={onCancel}
              >
                {returnLabel ? `Back to ${returnLabel}` : "Cancel"}
              </button>
            )}
            <SubmitButton
              className="min-h-11 w-full lg:w-auto"
              pendingLabel={`Saving ${primarySaveLabel.replace(/^Save /, "").toLowerCase()}…`}
              disabled={!ready || Boolean(preview.error)}
            >
              {primarySaveLabel}
            </SubmitButton>
          </div>
        </form>
      )}
      {eventType === "STARTUP_CLEANING_DISINFECTION" ||
      eventType === "CLEANING_COMPLETED" ? (
        <p className="mt-3 text-sm font-bold text-slate-600">
          Cleaning is tracked as its own activity. It does not reset a sample
          clock and does not replace the startup date.
        </p>
      ) : null}
    </div>
  );
}
