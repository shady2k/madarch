# List the two green files that cross the 30 s bound on a loaded runner

Change: madarch-x9a7.15
Base: 783d5611992d04cf75c64586943329959fad1a34
Tasks: madarch-x9a7.15
Kind: no-behavior

## Intent

The aggregate CI job's timing gate fails a pull request when a file the request did not change
measures over 30 seconds on a loaded runner. On PR #555 (run 48085373871) that happened to two green
files at once: `test/owner-daemon-stop.test.ts` measured 30 971 ms in shard 3 and 34 685 ms alone, and
`test/h3-real-disk-reconciliation.test.ts` 30 496 ms in the shard and 35 336 ms alone, both complete
and green in the same run. Run 48081259284 of PR #552 measured them 30 665 / 34 152 ms and
30 103 / 32 247 ms the same way, and on box alx3157-src2 the disk file measures 42.3 s at base
783d56119 and 40.9 s at that PR's head, so neither file became slow in one tree.

This change gives both files the place the project already keeps for a green file at the bound:
an entry in `test/slow-files.json` with the runner measurements and its repair obligation, the same
number as its committed single-file evidence in `.github/workflows/single-file-timings.json`, and its
own required job in the `slow-files` matrix of `.github/workflows/ci.yml`. The shards leave listed
files out, so the matrix job is their blocking coverage: nothing stops running, and the 30-second rule
keeps its meaning instead of being met by a rerun.

## Out of scope

The files' assertions, fixtures and case counts stay as they are: no case is dropped, merged or
relaxed, and no deliberate delay or concurrent worker is removed. The bound itself, the shard
assignment of every other file and the gate's margin under a loaded runner (the wider question in
`madarch-slow-file-budget-flakes-u3sht`) are not changed here.

## Rationale

What the two files pay for is the work their cases prove, not a fixture that grew by accident:

- `test/owner-daemon-stop.test.ts` (2 cases) creates a product, commits a minimal catalogue, starts
  the real daemon and then a standalone `serve`, waits for the catalogue to publish, reads GraphQL,
  stops, and starts again on the same store's PostgreSQL server. The daemon, serve and PostgreSQL
  start and stop are the subject of both cases.
- `test/h3-real-disk-reconciliation.test.ts` (1 case) pays three real fills through the disk plugin:
  each reads a four-file repository of 280 000-byte files, waits the plugin's deliberate 2 s
  extraction delay on every partition, drives two real workers concurrently and commits the product
  once. The three runs are ordinary partitioning, single-key partitioning and the regrouping that
  proves own-kind reconciliation keeps foreign blob evidence.

The listed seconds are the alone measurements of the failing run on `ubuntu-24.04`
(job 48085373871 of PR #555), because that is the runner where the bound applies; the earlier runner
sample and the box sample above are named in each entry's `defect`. The gate compares each listed
time with the committed single-file evidence within 100 ms, so
`.github/workflows/single-file-timings.json` carries the same two numbers.

## Preserved contracts

- server/survives-restart: the stopped-and-restarted server still answers every view request exactly as before it stopped; test/owner-daemon-stop.test.ts keeps proving it for the daemon and the standalone serve mode, now in its own required job instead of a shard.
- fill-orchestrator/publish: a partitioned plugin's own-kind output still publishes once per unit without retractions or disputes and keeps foreign blob evidence; test/h3-real-disk-reconciliation.test.ts keeps proving it with the same three fills, now in its own required job.

## Coverage

- server/survives-restart: test
- fill-orchestrator/publish: test

## Where it is seen

Kind: internal
Place: The required `slow-files` matrix jobs and the aggregate `test` job of GitHub Actions
Reason: The change registers two existing test files with the job that must run them; no page, command or request a reader uses changes.

1. Open the `test` job of a pull request that touches neither file and see the timing step pass.
2. Open the two `slow file test/…` jobs of the same run and see the complete files pass with 2 and 1 cases.

## Blocking questions

None.

## DONE WHEN

- `test/slow-files.json` lists both files as green slow entries with the runner measurements, an owner
  task and the repair obligation.
- `.github/workflows/single-file-timings.json` carries the same two numbers, and `bun run check:slow-tests`
  finds nothing.
- The `slow-files` matrix of `.github/workflows/ci.yml` runs each file, 1 and 2 cases, as a required job.
- A pull request that changes neither file passes the aggregate timing step.
