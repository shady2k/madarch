# An agent attempt and its records are written to the graph

Change: madarch-47vw.1
Base: 81e722f69105814a59da9230e36175d9789fc82b
Tasks: madarch-47vw.1
Kind: behavior

## Intent

A page written by an agent has to say where its facts came from: which claimed attempt of which unit generation wrote
them, and what that attempt itself recorded. Neither exists today — `system.operation` carries its unit, its author and
its receipt, and nothing names the claim that produced it; `system.progress` is the run's short record of state, and the
agent's plan and calls live only in the exchange file beside the run's trace.

This change adds the writing half of the graph journal the contract of ALX-2367 fixes:

- **The contract** (`src/graph/system-contract.ts`): two protected kinds and their relations — `system.agent-journal-attempt`
  (the unit's generation, the claim's job id and attempt, the unit and run names, and how many records the budget left
  out) linked to `system.unit`; and `system.agent-journal-entry` (a position, a closed kind, a state, a host-confirmed
  tool name and a static plan label) linked to its attempt and, for a reading card, to the assertion the read snapshot
  holds. An operation is linked to the attempt that wrote it, one attempt per operation.
- **The writer** (`src/graph/agent-journal.ts`): the attempt's uid is derived from the generation and the claim
  (`keyUid`), an entry's from its attempt and position, and every record is admitted through `publishGraphDrafts` —
  the graph's one writer — under the host's own bookkeeping grant.
- **The provenance** (`src/graph/operation-host.ts`): each new agent `submit_result` receipt names the attempt of the
  claim holding the unit in the same transaction as the operation and its links, and a returned receipt steps out
  before that line, so a repeat re-attributes nothing. A replayed deferred group names the attempt of the receipt it
  replays. The attempt's dropped count is written with the normalized snapshot.
- **Opening a question** (`open_question`): the host checks the agent's primary output scope, validates the target in
  the active graph and fences a single publication of the question and both links. The host supplies the question text
  from the reason and attributes the assertion to the configured agent. The same unit generation, target and reason
  identify one question. Its answer comes from the ordinary human edit.
- **File reads**: the host records successful ACP `readTextFile` calls after it serves the blob. The card points to the
  immutable assertion of the file's blob in the authorized read snapshot. It can survive retirement of the file.
- **The collector** (`src/fill/agent-journal.ts`, `src/plugin/agent.ts`, `src/fill/agent-graph.ts`): the turn's journal
  in memory — the last complete plan by position and state, with one of the engine's static categories or the words for
  an unavailable description; one card per call the host answered, by its `toolCallId`; 300 records and 128 KiB of
  UTF-8, the exchange record's own bounds, with the number of records left out.
- **The best effort** (`OperationHost.writeAgentJournal` and its wiring through the stage context): one transaction
  before the claim is released, `isActive` on entry and `fence` before the commit, and a lost claim or a refused write
  rolls back that transaction alone.

Tests: the recording case proves both directions of the provenance on a real queue — a new operation names its claim, a
returned receipt under the same and under the next claim re-attributes nothing, and a retry of the same job is a second
attempt of the same generation; the best-effort case proves the journal lands while the claim holds the unit and writes
nothing once it is lost; the collector's cases prove plan replacement and clearing, the static labels, one card per call,
the acceptance order and the stated budget.

## Out of scope

- The page-specific GraphQL projection and wiki page follow in PR 2 of `madarch-47vw.1` (`ALX-2372`).

## Changes to requirements

- agent-journal: **new** capability. Its five requirements (`attempt`, `records`, `budget`, `best-effort`, `question`) and their
  scenarios stand in `capabilities/agent-journal.md`.
- fill-orchestrator: **replace** the requirement `attempt`. The baseline says a worker "follows one unit through a lease,
  a draft, a validation and a publication"; this change adds that each new agent submission receipt names its claimed
  attempt, and that a returned receipt re-attributes nothing. The text of `docs/system/capabilities/fill-orchestrator.md`
  is left for the close of this change, as the gate prescribes.

## Preserved contracts

- fill-orchestrator/publish: a unit's facts are still published in one transaction at most once per generation, with the same receipt, fence and idempotency rules; the attempt's vertex and the operation's link to it are stated in that same admission, and a standing receipt still answers without writing.
- fill-orchestrator/attempt: the lease, the fence, the generation and the queue's settlement are unchanged; an attempt is named by what the claim already carried.
- graph-queries/rebuild: every kind, field and relation is declared in the protected contract and created by the store's schema preparation, so a clean start and an upgraded store hold the same tables and nothing is written by hand.
- fill-stages/configuration: a run that declares no journal writer, and a unit whose plugin has no agent part, write none — the wiring is optional at every layer it passes through.

## Coverage

- agent-journal/attempt: test
- agent-journal/records: test
- agent-journal/budget: test
- agent-journal/question: test
- agent-journal/best-effort: test
- fill-orchestrator/publish: test
- fill-orchestrator/attempt: test
- graph-queries/rebuild: test
- fill-stages/configuration: test

## Where it is seen

Kind: screen
Place: the entity page’s Agent journal view in the wiki and the agent-fill MCP session
Mockup: docs/changes/madarch-47vw.1/journal.html

- During an agent fill, the agent can open a question through `open_question` and receives its UID.
- When an agent turn ends, its normalized cards and plan can be read through the generated `/graphql` types.
- A retry of the same unit: a second attempt stands beside the first, and the operations of each name their own.

- Open Agent journal on an entity page to inspect the run, its attempts and Questions and answers. The view and checks
  are described in [Reading the agent journal on an entity page](journal-read.md).
