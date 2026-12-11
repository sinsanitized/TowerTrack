# Regulatory references

The sources below establish the requirements. TowerTrack applies the rule
configuration selected for each tower and effective date. Review the cited
provisions and the tower's Maintenance Program and Plan before relying on a
projected date.

## Official sources

- NYC Health publishes current registration, sampling, and reporting
  instructions. The city lists a 31-day operating sampling interval and a
  five-day deadline to report each collection date. [NYC Health cooling towers](https://www.nyc.gov/site/doh/business/permits-and-licenses/cooling-towers.page)
- The NYC adoption record links to the adopted Chapter 8 amendment and gives
  its May 8, 2026 effective date. [NYC Rules adoption record](https://rules.cityofnewyork.us/rule/amendment-of-rules-relating-to-reporting-requirements-for-cooling-towers/)
- The statewide requirements are published in 10 NYCRR Subpart 4-1. Section
  4-1.8 covers inspections and certification. [Subpart 4-1](https://regs.health.ny.gov/content/subpart-4-1-cooling-towers) · [Section 4-1.8](https://regs.health.ny.gov/content/section-4-18-inspection-and-certification)
- NYSDOH provides instructions for reporting through the state registry.
  [NYSDOH cooling tower registry guide](https://www.health.ny.gov/environmental/water/drinking/legionella/cooling_tower_guide.htm)

## Implementation and review

- Use the [New York rule matrix](docs/NYS_RULE_MATRIX.md) to trace configured
  obligations to their sources. Use [business rules](BUSINESS_RULES.md)
  for application behavior, including date calculation and corrections.
- The NYC Health page also lists annual plan-preparer certification for the
  Maintenance Program and Plan. The app currently tracks NYS annual
  certification by certification year. Staff must track the NYC plan-preparer
  form and its filing separately. [NYC Health certification guidance](https://www.nyc.gov/site/doh/business/permits-and-licenses/cooling-towers.page)
- Confirm corrective thresholds and applicable deadlines against the text in
  force. For example, the NYC Level 4 cutoff currently configured in TowerTrack
  is 1,000 CFU/mL or higher. Applicability and the required response depend on
  the active rule and the underlying record.
- Company workdays, operational target windows, assigned responsibility,
  guidance profiles, and New Jersey monitoring entries are application
  configuration. Verify any new regulatory requirement before enabling it with
  regulatory authority.
