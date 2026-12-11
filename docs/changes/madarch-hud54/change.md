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

Each agent unit of a token-capped fill gets a share of the cap, and no unit may
spend past it. The share is the cap divided between the agent units the run's
own plan names, divided by at most four: at the recorded 600,000-token cap and a
plan of two agent units it is 300,000, at four or more units 150,000. A plan of
one agent unit has nothing to share and keeps the cap alone. The divisor of four
is what the observed 949,604 tokens over 52 calls ask for — a quarter of the cap
leaves three quarters reachable for the other units — and dividing by the plan
itself keeps 75% of a short plan's cap from becoming unreachable (review
ALX-3632). The share counts cache reads and spend from earlier attempts of the
same unit, and the shared cap still applies to the sum.

A unit is held to its share **inside its turn**, not only when the turn reports.
Two live signals are priced, and the larger is charged:

- the context each tool call re-sends: every new tool call is one more request
  that carries the whole context, priced from what madarch itself answered the
  agent (one token per four bytes) and, when the agent reports a larger context
  in `usage_update`, from that figure. The observed run reported its cache reads
  only when the turn ended, and streamed almost no text, so this is the signal
  that runs before the provider's report;
- the turn's streamed text, as before.

A turn the share crosses is cancelled at once, and the provider's later report
replaces the estimate: the row keeps the cancellation and states the corrected
spend and the estimate at the cut. A report that comes in under the share does
not revive the unit, because the cancel was already sent.

A share needs a cap. The owner's decision of 2026-11-30 removed the hard cap and
left an optional soft pause; a run pressed without a cap has no run budget to
divide, so no share is invented for it, and its bound stays the loop breaker
(which counts calls whatever the settings say) and the plugin's declared bounds.
A run with a pause threshold pauses once the spend is *reported*: an unreported
estimate decides no pause, by that decision's own words, so the pause cannot act
before the report and the share is the only bound that can.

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

1. Run the two-unit fixture with a token cap and a reading agent.
2. Read the stopped unit's spend, its share, the live estimate at the cut and
   the action it should have taken instead of reading on.
3. Check that the independent unit published in the same run, which ends partial
   rather than failed.

## DONE WHEN

A single-worker fixture run stops a reading unit at its observed share, inside
its turn, and then publishes an independent unit within the same run. The
journal records the unit's actual spend, its share, the live estimate at the cut
and the earlier action.
