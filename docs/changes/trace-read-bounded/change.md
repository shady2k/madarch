# The run page trace read folds the file instead of buffering it

Change: trace-read-bounded
Base: e6234d6c63c9f76ec66725285596d1885f67464e
Tasks: madarch-64o5.157
Kind: no-behavior

## 
Intent
The run page status poll reads the trace file of a running fill. summarizeTraceFile folds it in 1 MiB chunks over two
passes without retaining a TraceSpan per line: pass 1 collects parent ids, the span count, the clock bounds and
agent.usage, pass 2 keeps nodes only for parents, step-carriers and roots and folds pure leaves into parental
aggregates. summarizeTraceFile memoizes the reader's totalLines so a repeated poll does not re-scan the file.
readFillProgress folds one trace file incrementally per reader; the reader carries only its current chunk prefix and
the tail it has accepted. The public builders and the run query keep their byte-exact contract, so the poll cost
drops from the size of the whole trace (about 1 MiB of lines for a 961 MiB / 1.16M-span file) to the current chunk
prefix and the few retained nodes.

## 
Out of scope
- The run page's other reads (problems, the fill status, the other reports) and the stage steps of fill progress beside the fold.
- A changed JSON shape: every reported number, name, step row and agent-usage map is unchanged; only the allocation path differs.
- Peak RSS of the served process beyond the fold: the browser walk, the storage server and the agent fill keep their own budgets.

## 
Rationale
A whole-file line buffer lets the run page poll hold the trace file's lines (about 1 MiB for a fill trace) and build a
TraceSpan per line on every status poll; the two-pass chunked fold keeps the same values with a 1 MiB chunk, a carry
across chunk boundaries, and per-poll memory bounded by the retained parent/step-carrier/root nodes and the live
reader's prefix. The auxiliary readers and the progress fold keep their contracts so the run page output is unchanged.

## 
Changes to requirements
None.

## 
Preserved contracts
- summary-fold-output: names, spanCount, wallMs, agentUsage stay byte-equal to the public builders
- span-delivery: same lines once across 1 MiB chunks, tail once, empty lines skipped, reset on truncation
- builder-parity: identical name stats and step rows from the public span builders on the same fixtures
- live-reader-memo: unchanged totalLines returns the same spans; appends, tail, empty lines, truncation stay byte-exact
- fill-progress-fold: same stages, steps, attempts, tokens, cost per file and reader against the full fold
- malformed-lines: exact file and line in the the trace line is not JSON message, rethrown by the live reader
- test-only: test/trace-mem-guard.test.ts pins parity, boundaries, errors, reader lifecycle, the 130 MiB fold

## 
Coverage
- guard suite: parity, boundaries, errors, reader lifecycle, the 130 MiB fold
- contract suites: 19 pass / 0 fail on the box; product tsc noEmit 0 errors
- no-behavior: byte-exact parity fixtures and the live reader tests keep the output contract

## 
Blocking questions
None.

## 
Design and decisions
The graph read stays behind /graphql (decision 0036); the trace read stays file-local in src/obs/trace-report.ts. The summary index (name/step/leaf keyed maps) is rebuilt per file; the reader reuses one 1 MiB Buffer.allocUnsafe across reads of the same file and per fd; progress folds per reader and per file in src/obs/progress.ts without a per-poll full fold.

## 
Acceptance evidence
Box run on alx2023-trace-mem (4 vCPU / 8 GiB, bun 1.4.2): bun test test/trace-mem-guard.test.ts --timeout=300000 => 5 pass / 0 fail; the four contract suites => 19 pass / 0 fail; bun x tsc --noEmit => 0 errors. The fill-trace suite fails on the box with the same fill-gone state as the restored baseline (the box lacks cgroup delegation for the plugin sandbox: madarch is not delegated a cgroup it may bound plugins in), so that failure is the box environment, not this change.

## 
DONE WHEN
The run page status poll of a ~961 MiB / 1.16M-span trace file no longer retains the trace lines or a TraceSpan per line; the summary, report, steps, agent-usage, live-reader and fill-progress contracts read byte-identical values; the committed regression tests (parity, boundary, errors, reader lifecycle, bounded functional fold) pass on the box.
