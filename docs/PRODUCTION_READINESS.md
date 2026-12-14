# TowerTrack production readiness

**Release decision pending CSI verification.** The local gates passed against
synthetic data. The live deployment, production recovery chain, operator
access, and historical applicability still need CSI sign-off.

## Release gates

- [ ] **Deployment operator** verifies the candidate revision's GitHub Actions
      run and confirms the final image starts on the target architecture with
      a disposable PostgreSQL restore. Review repository visibility and access,
      then check the deployment's
      unique secrets and account roles, and confirms that demo accounts and test
      settings are absent. Run the HTTPS sign-in and database connectivity checks
      using the actual Caddy configuration. Keep a known-good image and Compose
      configuration available. [Deployment](../DEPLOYMENT.md)
- [ ] **Database operator** rehearses both additive migrations on an isolated
      restore of the expected schema, records migration duration, checks the audit
      and event counts, and watches for table locking during the rollout. Inform
      staff they will need to sign in again. [Deployment](../DEPLOYMENT.md)
- [ ] **Backup operator** verifies live Supabase point-in-time recovery, a recent
      complete encrypted database and uploads pair, access to recovery credentials,
      retention ownership, and working alert delivery. Record a full isolated
      restore within 30 days of release. Compare observed recovery with the targets
      of 15 minutes of database data loss, 24 hours of file data loss, and four
      hours to restore service. Verify sign-in, sample records and opened uploads
      before accepting the drill. [Backup and restore](../BACKUP_RESTORE.md)
- [ ] **Compliance owner** confirms jurisdiction assignments and reviews the
      remaining historical certification issues on an isolated restore, including
      corrections or voids of a tower's first event. Keep the Lindiana apply CLI
      out of launch procedures. Confirm whether CSI needs its workbook-specific
      matching or needs to reconcile any earlier batches.
      Reconcile unexpected projection differences before using affected deadlines
      as the sole compliance record. [Engineering roadmap](ENGINEERING_ROADMAP.md)
- [ ] **Operations lead** observes an operator complete one representative
      workflow from Today to a saved record, match a lab result to its sample, and
      find the saved record on a phone. Confirm ownership for backup alerts,
      incident escalation, and compliance review. [Quick start](../USER_GUIDE.md)
      [Incident runbook](INCIDENT_RUNBOOK.md)

## Operator-only verification

The local rehearsal uses fictional records. CSI operators must verify the
following against their authorized deployment and keep the evidence internally.

- **Repository and release.** Confirm intended repository visibility, team
  access, and required review and status checks on `main`. Approve the
  promotion pull request and its exact commit and image digest.
- **Deployment and database.** Confirm the production hostname, TLS, allowed
  ingress, database credentials and roles, absence of demo/test settings,
  pending migration state, and access to the previous deployable image.
  Confirm that expected real accounts can sign in again after upgrade.
- **Recovery.** Confirm Supabase PITR, encrypted off-site backup access,
  retention, alert routing, upload coverage and a recent full isolated restore.
  Record the measured recovery point and elapsed restore time.
- **Business acceptance.** Have the compliance owner validate jurisdiction,
  incomplete evidence and open historical exceptions. Observe staff complete
  a representative workflow in staging with approved data. Record escalation
  contacts and who can authorize a production cutover or rollback.

Use the [promotion, smoke test and rollback checklist](../DEPLOYMENT.md#promote-a-release).

## Known limits

- The comparison utility is read-only and runs against a local restore.
  Historical repair or regulatory interpretation requires a separate decision.
- The latest synthetic benchmark found stable rebuild query counts and more
  read work after annual rollover coverage. Measure Planning, Today, Deadlines
  and event writes on representative staging data. Record p50, p95 and database
  lock and connection usage before accepting production capacity.
- Browser coverage exercises representative workflows. Operator feedback will
  determine whether future reporting, attachments or bulk-entry work saves time.

Record the approved revision, operator, release date, evidence and any accepted
exceptions in CSI's internal operations records. Keep live data and credentials
in approved private storage.
