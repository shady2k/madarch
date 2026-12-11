# Give each agent unit a share of a capped fill

Change: madarch-hud54
Base: 8876426d7c477229507501146030eb84f97eff5f
Tasks: madarch-hud54
Kind: no-behavior

## Intent

One domain unit made 52 tool calls without submitting a batch. The fill
reported 949,604 tokens, including 903,262 cache reads. The existing instruction
to submit a first supported batch within ten calls did not change that result.

## Rationale

Each agent unit in a token-capped fill can spend one quarter of the run cap,
rounded down with a minimum of one token. At the recorded cap of 600,000
tokens, the share is 150,000, leaving three quarters for other work and
putting the unit's threshold below the recorded 200,000-token run pause.
The share is a ceiling on observed spend, so many units can use less than
their share. The existing shared cap still applies to their sum.

The meter includes cache reads in this share and adopts spend from earlier
attempts of the same unit. It cancels a turn when the live text estimate
reaches the share. When usage arrives with the prompt response, the journal
states the provider's corrected spend and, when applicable, the live
estimate at cancellation. The provider can report a jump past the share
after it has already spent the tokens. Cache reads absent from the stream
cannot be counted early, so this bound may not prevent the exact live
overrun when the adapter reports all its usage at the end.

## Out of scope

Changes to the run-wide cap, soft pause, loop breaker, ACP adapters and
sandbox transport belong outside this unit accounting change.

## Changes to requirements

None.

## Preserved contracts

- fill-orchestrator/cancel: the run-wide pause retains its own threshold and lifecycle.
- fill-orchestrator/publish: accepted batches stay visible and independent units can publish.

## Coverage

- fill-orchestrator/cancel: run-budget-pause, fill-run-budget-bound
- fill-orchestrator/publish: plugin-agent-fill

## Where it is seen

Kind: log
Place: The fill run journal

1. Run the two-unit fixture with a token cap.
2. Read the stopped unit's spend, share and earlier action in the journal.
3. Check that the independent unit published in the same run.

## DONE WHEN

A single-worker fixture run stops a reading unit at its observed share
and then publishes an independent unit within the same run. The journal
records the first unit's actual spend, share and earlier action.
