# TowerTrack production readiness

**Release decision pending CSI verification.** The local gates passed against
synthetic data. The live deployment, production recovery chain, operator
access, and historical applicability still need CSI sign-off.

## Release gates

- [ ] **Deployment operator** verifies the candidate revision's GitHub Actions
      run, reviews repository visibility and access, checks the deployment's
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
      open annual rollover and historical certification issues on an isolated
      restore. Confirm whether CSI relies on the Lindiana staging CLI. Keep it out
      of production procedures pending a fix and provenance review if applicable.
      Reconcile unexpected projection differences before using affected deadlines
      as the sole compliance record. [Engineering roadmap](ENGINEERING_ROADMAP.md)
- [ ] **Operations lead** observes an operator complete one representative
      workflow from Today to a saved record, match a lab result to its sample, and
      find the saved record on a phone. Confirm ownership for backup alerts,
      incident escalation, and compliance review. [Quick start](../USER_GUIDE.md)
      [Incident runbook](INCIDENT_RUNBOOK.md)

## Known limits

- The comparison utility is read-only and runs against a local restore.
  Historical repair or regulatory interpretation requires a separate decision.
- Synthetic timings support the Planning query change. Production concurrency,
  connection-pool sizing and full large-workbook import performance were
  outside that benchmark.
- Browser coverage exercises representative workflows. Operator feedback will
  determine whether future reporting, attachments or bulk-entry work saves time.

Record the approved revision, operator, release date, evidence and any accepted
exceptions in CSI's internal operations records. Keep live data and credentials
in approved private storage.
