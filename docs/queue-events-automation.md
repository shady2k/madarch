## Queue, events and automation

These are opt-in kernel plugins, not enabled by the default application composition. Grant `pg-boss` access to
`storage`; grant `events` access to `queue`; grant `automation` access to `queue`, `events` and `operations.scoped`.
The host enables `operations.scoped` only by supplying `createOperations({ host, ruleHost, ... })`. `ruleHost` must
resolve current access and revocation notifications for the exact rule, principal and workspace binding. Never use
the interactive workspace as the rule's host. The effective permissions are the intersection of live rights and the
rule's configured ceiling. Scoped automation cannot invoke application-wide operations.

- `events.emit` stages one delivery per matching system subscription in the explicit workspace. Keep event IDs stable
  across retries and subscription IDs stable across restarts. Register subscriptions before emitting; this is not an
  event store with replay to future subscribers. Use `await events.stage(tx, event)` inside the transaction that changes
  domain state; `emit` owns a separate transaction and is for standalone events only. Use the same system registrations
  on all replicas sharing the queue.
- PostgreSQL commits broker insertion and outbox acknowledgement together through the same `storage.v1` transaction.
  Process loss before acknowledgement leaves the outbox entry pending. Sent entries retain a deduplication key but
  drop the payload. Keys are not automatically expired. Fan-out is staged in one statement and forwarded in batches
  of up to 100. Events and automation use separate workers on the same PostgreSQL pool.
- Broker execution is at least once, not exactly once: consumers must make their own effects idempotent. Automation
  does not retry a reported `unknown` write outcome. A revocation aborts the operation signal; it does not undo a
  committed effect or forcibly terminate an operation handler that ignores cancellation.
- Persist each rule's `revision` and change it whenever the definition changes. Jobs bind the revision, principal and
  permission ceiling at enqueue time. A stale job does not execute under a replacement rule.
- Cron expressions use an explicit IANA time zone. The next occurrence is delivered by the same queue, with the
  embedded pg-boss scheduler disabled. An existing scheduled occurrence can survive process restart. There is no
  history backfill before a rule is installed. Automation keeps the last 1,000 attempt outcomes in process memory,
  filtered by workspace; this is not a persistent audit log.
