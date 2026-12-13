# Business rules and operational behavior

Use the [regulatory reference list](REGULATORY_REFERENCES.md) to establish
authority. This page describes what TowerTrack calculates and tracks. The
[NYS rule matrix](docs/NYS_RULE_MATRIX.md) maps specific requirements to
implementation and citations.

## Rule profiles

- NYC towers use the NYC and NYS baselines together. A shared physical
  requirement uses the applicable timing and retains the relevant citations.
  NYS-only towers use the state baseline.
- Effective assignments select the rule configuration for each event date.
  An organization-owned profile affects towers explicitly assigned to it
  within that organization. Timing and rule edits to an assigned profile
  create a new effective-dated version. Earlier event dates keep their prior
  rules.
- Company and custom policies carry their own authority. Guidance and pending
  regulation can generate review work. Confirm the authority and applicability
  before activating a rule.

## Dates and work

- Store calendar dates as date-only values. Use `America/New_York` for the
  operational day and timezone-aware timestamps for hour-based rules.
- A target window helps plan work. The hard due date comes from the applicable
  rule. A weekend or holiday may change the available working days.
- The company calendar excludes weekends and observed federal holidays,
  with Veterans Day treated as a workday and the Friday after Thanksgiving
  treated as a holiday.
- A plan can coordinate jobs and show scheduling conflicts. A compliance clock
  moves when qualifying work is recorded with its actual date.
- Cleaning, disinfection, inspections, Legionella sampling, and routine
  bacteriological sampling have separate completion evidence. Confirm that
  sampling took place under the operating conditions the requirement specifies.

## Sampling, results, and reporting

- Qualifying collection anchors the next routine Legionella period. Dedicated
  samples can fulfill overlapping requirements only when the rule and the
  recorded links establish that qualification.
- Laboratory results link to the active sample on the same tower. Result dates
  and measured values may initiate corrective follow-up.
- NYC portal reporting is a separate obligation. A reporting record links to the
  exact obligation and sample and retains the due date and actual submission
  date. A valid late submission shows **Completed late**. Reporting updates
  leave the sampling clock anchored to collection.
- NYS annual certification is tracked by certification year. The year being
  certified and the actual filing date are recorded separately. Ambiguous
  historical submissions require review.
- Service responsibility identifies who should act or follow up. Legal
  responsibility depends on the applicable regulations and agreement.

## Correction and history

An authorized user records the reason and corrected facts. The original record
stays in the ledger. Affected obligations are rebuilt from active events and
effective rule assignments. The app prevents voiding a sample while it has an
active linked laboratory result. Imported unverified workbook dates need
verification before they can satisfy a compliance obligation.

Regulatory applicability, missing baseline evidence, and corrective decisions
remain subject to qualified review. See [assumptions and limits](ASSUMPTIONS.md).
