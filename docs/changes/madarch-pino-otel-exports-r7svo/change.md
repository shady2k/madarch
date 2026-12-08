# Write the engine's log with Pino, and post a run's spans with the standard OTLP exporter

Change: madarch-pino-otel-exports-r7svo
Base: 05f0cde393d2d46d24043adfbf5c6be512e6dc4f
Tasks: madarch-pino-otel-exports-r7svo
Kind: no-behavior

## Intent

The engine's structured log was assembled by hand (`src/obs/log.ts`): the record's keys, the level filter, the ISO
timestamp, the error shape, the plain-text line a process without a run printed to its own streams, and the append into
the run's log file and its mirror. Pino writes that record now — one logger for the process, its level, its message key,
its timestamp, its level names, its error serializer and its destination are configuration, and the engine keeps only
what is its own: which run's files a line lands in, and that a process with no run prints its warnings and failures
alone.

`src/obs/log.ts` still decides where a line goes: the run's own `.log.jsonl` beside its trace, the copy under
`MADARCH_TRACE_OUTPUT` when one is named, and the process's own stream (every record of a run that asked for it; a
warning or a failure when no run is open). It no longer builds a string.

The spans keep the offline evidence sink — the one JSON line per span in the store's `traces/` folder, which
`src/obs/trace-report.ts`, `src/knowledge/logs.ts` and `madarch trace` read, under its retention and byte bounds — and
gain OpenTelemetry's own export beside it: when the environment names a collector through the standard variables
(`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT`), each run's spans are also posted there by the
SDK's `BatchSpanProcessor` and `OTLPTraceExporter`, flushed when the run closes. The sink is written whatever the
collector does; a collector that is down costs the run nothing.

The network copy is telemetry and never the work: a collector that refuses the batch rejects the exporter's promise
(an `OTLPExporterError` on an HTTP 400), and that rejection is taken where the shutdown starts, so it changes neither
the answer nor the process's exit code. A stopping process (`Server.stop`, before the `process.exit` of
`src/product-wiki/serve.ts`) waits for what the run handed its collector through `flushTraceExport`, bounded by
`TRACE_EXPORT_FLUSH_MS` (2 s) so that a collector which is down or silent never holds a stop open.

## Out of scope

The sink's own encoder (`otlpLine`, `otlpValue`, `aggregateAttributes` in `src/obs/trace.ts`) stays. It writes the record
the readers read, and this change keeps that record byte for byte: the standard encoder answers `kind` as a number, the
status code as a number and an integer attribute as a number, while `src/obs/trace-report.ts:148` and
`src/knowledge/logs.ts:459` read `status.code === 'STATUS_CODE_ERROR'` and `src/knowledge/logs.ts:451` reads `intValue`
as a string, so replacing it is a change to the readers and to every stored trace, not an encoder swap. The bounds it applies (age, bytes, run count) and
the folds (`AGGREGATED_SPANS`, the summary line) are the evidence sink's own contract and are untouched.

The startup records (`startupBegin` in the same module) are not a log line: they are a versioned evidence record read by
`test/startup-trace-*.test.ts`, written straight to the process's descriptor, and they stay as they are.

## Rationale

The owner's rule: mature libraries where a mature library exists (the architecture audit, P2 item 6, "Use Pino for generic structured logging and supported OpenTelemetry exporters for standard network export.
Retain the bounded, per-run offline evidence sink and its cursor/retention contract where required. Check record parity
before replacing its encoder").

Pino 10.4.0 is the maintained major of the pinned engine's runtime (bun 1.4.2, Node 20+ APIs); its synchronous destination
keeps the property that mattered in the hand-built writer — a line is on disk when the call returns, so a fill that dies
still holds its last record. `@opentelemetry/exporter-trace-otlp-http` 0.208.0 is the release line of OpenTelemetry JS
that pairs with the pinned `@opentelemetry/sdk-trace-base` 2.2.0 and `@opentelemetry/api` 1.9.0.

Nothing a reader sees changes. A record is still `{"level":"info","time":"…Z","traceId":"…","spanId":"…","message":"…",…}`,
read by the same `readLogs`, and the trace file's lines are the same lines. The one visible difference is that a process
with no run now prints its warning or failure as that same JSON record on stderr instead of a one-line plain-text
rendering of it: the plain-text form was the hand-built formatter, and the record is what the run's log holds.

## Preserved contracts

- product-wiki/logs: the Logs page reads the engine's records and a run's spans through the same reader (`src/knowledge/logs.ts`), so the level, the moment, the message, the caller's fields and the error a record states are unchanged, as are the span fields `src/obs/trace-report.ts` reads.

## Coverage

- product-wiki/logs: test

## Where it is seen

Kind: internal
Place: the engine's log files, the process's own streams, and a run's spans on a configured collector.
Reason: The records and the evidence file are what a person reads; no page or command answer changes.

1. A fill fails; its log file holds the failure as the record it always did, and a person with no run open sees the same
   record on stderr instead of the plain-text line.
2. A deployment names `OTEL_EXPORTER_OTLP_ENDPOINT`; a run's spans arrive at its collector and the store's `traces/`
   folder still holds every span.

## Blocking questions

None.
