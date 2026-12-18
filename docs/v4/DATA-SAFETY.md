# Migration, backup and recovery

1. Stop writes and wait for active jobs. Make a private, encrypted copy of backend/data, source files, outputs and project-specific configuration. Keep credentials out of Git. Test restore in a separate offline directory before upgrading.
2. Start one backend process. Project schema 1 stays readable. The store checks the original envelope, derives missing source hashes in memory and persists additive fields at the next successful save. Old approvals have no invented context. Existing media cues capture the available pre-edit evidence at first update. There is no SQL migration.
3. Confirm project counts, source IDs, timing, chapter order and approvals. Close old editor tabs and preview again. Remote deployments must review the new loopback default before starting.
4. A stale revision needs a reload. For damage use Projects → Recover a copy. This reads the verified rolling backup into a new project ID. Check the last edits and paused provider state against the original. Only one previous revision is retained.
5. If both copies fail, stop the service, preserve the damaged directory separately and restore the independent backup into a clean installation. For rollback, restore the matching pre-upgrade code and backup together. Compare exports before resuming.

Project JSON includes private source, history and translations. Browser tab drafts may live in session storage. Checksums detect damage and accidental changes. They do not authenticate a malicious local writer. Atomic replacement does not coordinate multiple servers.
