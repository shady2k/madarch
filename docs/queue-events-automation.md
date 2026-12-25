## Queue, events and automation

The PostgreSQL application stages automation deliveries through the `storage.v1` outbox. Only `serve` starts
its relay and automation consumer; short-lived CLI clients can save rules, queue runs and request cancellation
without taking work from the server. Run one serving process per database for this worker configuration.

Rules, revision timestamps, run history and cancellation requests are persisted in PostgreSQL. A graph event is
staged in the same transaction as its graph mutation. Event rules match the exact workspace and topic; deliveries
cannot pick up a revision saved after the event. Schedule rules use `cron-parser` with an explicit IANA time zone.
The worker discovers new schedule revisions and stages the next occurrence through the same outbox. After downtime
an already queued occurrence can run once; subsequent scheduling skips past missed intervals. Old revisions do
not acquire the authority of their replacements. A repeated delivery cannot create a second run for the same
rule revision and event or occurrence.

The scoped operations registry still resolves live access for the exact workspace and principal and intersects it
with the stored permission ceiling. If that binding is not available on the server, execution is denied. Scoped
runs cannot mutate automation definitions or start more automations. Cancellation requests survive process
boundaries; they stop further work, but do not undo effects already committed. An uncertain write remains
`unknown` and is not replayed. Progress and aggregate ACP usage use one per-run sequence.

`platformEvents` is a separate opt-in service for explicitly registered system subscribers. Register before
emitting; it does not replay to future subscribers. Stage a delivery inside the caller's transaction when it
must commit together with a domain change (`events.stage`); use `events.emit` for standalone events. Pass the
second argument of the storage transaction callback to staging APIs, never the SQL transaction. The handle
has no SQL methods and is valid only within that callback and for the storage instance that issued it.

Operation receipts include a bounded response summary: the shape of a successful response or a fixed reason
for validation, denial, cancellation, or an internal failure. They never include response values or exception
text. The digest still covers the response on completed calls and covers the fixed reason on rejected calls.
Client-aborted reads are visible under **All**, not under **Changes** or **Errors**. A confirmed write outcome
is retained even when the client disconnects before receiving the reply.
