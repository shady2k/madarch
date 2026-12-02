# Keep driving a fill while a ready job becomes claimable

Change: madarch-3qhw
Base: a418ba651c53f0abcda59d47e984ce2a93174530
Tasks: madarch-3qhw
Kind: no-behavior

## Intent

A fill should finish its ready work when the queue can hand it out. A database
clock correction can move the queue's claim time behind the start time of a
job just enqueued for a ready unit.

## Out of scope

Queue clock policy and temporal graph selection.

## Rationale

Two confined runs of `test/fill-trace.test.ts` reproduced the stop. In one
run, the disk repository unit was ready at generation 1 before its first
attempt. In the other, the disk file unit was ready at generation 1 after its
partition joined. Each job was still `created` in pg-boss while the run's
job remained active. The job's start time was 59 ms and 32 ms ahead of the
respective `run-waiting` event. In both cases the progress sequence put
`run-waiting` after the event that made the unit ready, even though its
timestamp went backwards. Both units reported a null retry deadline.

After an empty pass, the host gives ready jobs up to three rechecks, pausing
50 ms before each one. A claim resets this allowance. A job that remains held
or unclaimable consumes at most four consecutive idle passes and progress
events when only ready work can move. The host reports the ready unit in the
unsettled result. Running units and scheduled retries can still use the
existing 60-second budget. The host measures that budget and its reported
wait time with a monotonic clock.

The two older graph errors concern assertion visibility. PR #452 changed the
operation's writable-state check and the exact generation lookup to read
current fill state in transaction order. Both captures found the ready
generation and its queue job. The driver stopped after an empty claim.

## Preserved contracts

- fill-orchestrator/admit: the ready transition and the queue insertion commit together.
- fill-orchestrator/attempt: the worker claims the job before it starts the generation.

## Coverage

- fill-orchestrator/admit: test
- fill-orchestrator/attempt: test

## Where it is seen

Kind: command
Place: `bun test test/fill-ready-visibility.test.ts`

1. Admit one unit into the real queue and set its job's start time in the future.
2. Make the job claimable at the first `run-waiting` event and check that
   the run succeeds after one attempt.
3. In a second run keep the job unclaimable. Check that the host returns
   after four idle passes and names the still-ready unit in its result.
