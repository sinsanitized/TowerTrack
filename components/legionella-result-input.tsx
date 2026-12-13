"use client";

import { useState } from "react";

export function LegionellaResultInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [mode, setMode] = useState<"" | "NONE" | "DETECTED">(
    value === "0" ? "NONE" : value ? "DETECTED" : "",
  );
  const noneDetected = mode === "NONE";

  return (
    <fieldset className="min-w-0 sm:col-span-2">
      <legend className="label">Legionella result · Required</legend>
      <p className="mt-1 text-sm text-slate-600">
        Choose the result shown on the lab report.
      </p>
      <div className="mt-2 grid gap-2 min-[430px]:grid-cols-2">
        <label className="entry-choice">
          <input
            type="radio"
            name="legionellaResultMode"
            checked={mode === "NONE"}
            required
            onChange={() => {
              setMode("NONE");
              onChange("0");
            }}
          />
          None detected
        </label>
        <label className="entry-choice">
          <input
            type="radio"
            name="legionellaResultMode"
            checked={mode === "DETECTED"}
            onChange={() => {
              setMode("DETECTED");
              onChange("");
            }}
          />
          Detected
        </label>
      </div>
      {mode === "" ? null : noneDetected ? (
        <input type="hidden" name="cfuPerMl" value="0" />
      ) : (
        <label className="mt-3 block">
          <span className="label">Result (CFU/mL) · Required</span>
          <span className="mt-1 block text-sm text-slate-600">
            Copy the number shown next to CFU/mL on the lab report.
          </span>
          <input
            className="field mt-1"
            name="cfuPerMl"
            type="number"
            min="0.000001"
            step="any"
            required
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      )}
    </fieldset>
  );
}
