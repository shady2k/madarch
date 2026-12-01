# The manifest publication suite moves to the slow list with its required job

Change: madarch-mmzn
Base: 32951f6d218f539ba399a0c8baa8d62e0e033d06
Tasks: madarch-mmzn
Kind: no-behavior

## Intent

`test/manifest-publication.test.ts` sits on the repository's 30 second bound. Its committed
single-file evidence was 27 064 ms, and job 142752743479 of pull request #441 measured the complete
file 30 785 ms in shard 3 and 32 463 ms alone, so the gate "No test over 30 s hides outside the slow
list" could not stay green and unrelated pull requests failed it.

The file's cost is the work its 42 cases do, not a repeated setup: each case publishes a catalogue of
its own, and 34 of them open a fresh database on the run server's contract template (about 27 ms
each), four contract templates are prepared (about 280 ms each), and the publication calls are what
the case is about. No case can become cheaper without the publication it does not make, so the file
moves to `test/slow-files.json` as a green entry and keeps blocking coverage: the slow-files matrix of
`.github/workflows/ci.yml` runs it as its own required job, and the shards leave it out.

The change also records that PR #441 did not slow the file. Its base `3d3317746` and `32951f6d2` were
run in the same box (`alx1717-manifest-slow`, 2 vCPU, 4 GiB, arm64) and the complete file took 12.69 s
and 12.66-12.77 s.

## Out of scope

The file's cases and their assertions, the 30 second threshold, the half-threshold exit bound
(15 seconds), the PostgreSQL test preload and the contract templates are unchanged.

## Rationale

Kind `no-behavior`: no product behaviour and no test assertion changes. A file measured above the
threshold on a runner belongs in the slow list by the repository's own rule, and it keeps its
blocking coverage through a named required job instead of only the allowed-to-fail nightly run.

## Preserved contracts

- All 42 cases of `test/manifest-publication.test.ts` and the 302 assertions they make stay exactly as
  they are: the bounded counter, the five invalidation kinds, the two rollbacks, the two aborts, the
  queued-publication ordering, the watcher, the identity and the startup binding cases.
- The file stays blocking: the shards leave it out because the list names it, and the `slow-files`
  matrix runs the complete file once per required CI run and fails when fewer than 42 cases pass.

## Coverage

None.

## Where it is seen

Kind: internal
Place: the repository's required CI checks
Reason: the list and the workflow decide which job runs which file; a reader reaches neither.

## Blocking questions

None.

## DONE WHEN

- `test/slow-files.json` carries `test/manifest-publication.test.ts` as a green entry whose seconds
  match its committed single-file evidence.
- `.github/workflows/ci.yml` runs the complete file in the `slow-files` matrix with 42 cases, and the
  shards no longer take it.
- `bun run check` and `bun run check:slow-tests` pass, and `bun test ./test/manifest-publication.test.ts`
  reports 42 passes.
