# Agent journal

Capability: agent-journal

## Purpose

What one claimed attempt of one agent unit recorded about itself, in the graph the fill writes: the attempt, the
operations its facts were written by, and the normalized records it accepted — the steps of the agent's last plan and
the calls the host answered. The journal is a record of the attempt, never a part of what the attempt owed: it is
written as a best effort of its own, and nothing a reader of the run's facts depends on moves with it. It holds no words
the agent wrote: an ACP title, an argument, a result, an error message, a path or a hidden thought stays in the exchange
file and the run's logs, which have a term of their own.

## Requirement: attempt — An attempt is the claim that ran a unit generation
A new agent `submit_result` receipt shall name the attempt that wrote it: a protected system vertex keyed by the unit's
generation and the claim's own job id and attempt, never by a clock, and linked to the unit it runs. A retry of the same
generation shall be a second attempt of its own, and an operation a returned receipt answers shall keep the attempt that
wrote it — the claim that later found the receipt re-attributes nothing, and no second attempt is written for it. A
replayed deferred group shall name the attempt of the receipt it replays, not the claim that replays it, and a receipt
older than the journal shall leave the replay unattributed rather than guessed at.

### Scenario: retry-is-another-attempt
- Given: a claimed job whose first attempt writes one operation, and the queue handing the same job out again after its lease ends
- When: the second claim runs an operation of its own
- Then: the unit has two attempts, the first operation names the first claim and the second operation names the second, and the first link is unchanged

### Scenario: returned-receipt-keeps-its-attempt
- Given: an operation the first claim admitted and its receipt, and a second claim of the same job
- When: the second claim executes the same operation key
- Then: the standing receipt answers, no attempt is written for the second claim, and the operation still names the first attempt

## Requirement: records — An attempt's records are the host's own account
An attempt shall hold records ordered by the position the collector accepted them at, and never by a clock. A record
shall be one of the closed kinds: a step of the agent's last complete plan, with its position and one of the states
`pending`, `in_progress` and `completed`, labelled with one of the engine's static categories `Read graph`,
`Check evidence` and `Submit facts` when the agent's step matches one exactly and with the words that say no description
is shown otherwise; or a card of a call the host confirmed, with the name of a tool madarch itself answered and the state
of the answer. A later complete plan shall replace the previous one, and an empty plan shall clear the section. Updates
of one call shall move its card rather than add another, and a call the host refused shall be one card that says so. The
attempt shall state how many records the budget left out. A successful host `readTextFile` card shall refer to the
immutable blob assertion for the file in the snapshot that supplied the read, when that assertion is available.

### Scenario: plan-replaced
- Given: an agent that states one plan of two steps and then a second plan of one step in the same turn
- When: the turn's journal is written
- Then: the attempt holds the step of the last plan alone, and no step of the earlier plan

### Scenario: no-agent-words
- Given: an agent whose plan step and tool call title each carry a marker word
- When: the turn's journal is written
- Then: no record of the attempt holds the marker, the plan step is labelled with the words for an unavailable description, and the card names the tool the host answered

### Scenario: historical-file-fact
- Given: a file with a graph assertion naming its blob
- When: the host serves the agent's file read and records the journal
- Then: the card points to that assertion, which keeps the file's identity available after the active file is retired

## Requirement: question — An agent can open a question about a primary output
A claimed agent unit shall offer `open_question` when the installed question contract and its host authority allow it.
The host shall accept only a visible target in the unit's primary output scope and one of the reasons `confirm_fact` or
`clarify_scope`. The active claim shall write one question, its target link and its attempt link in one fenced
transaction. The configured agent shall author the fixed question text. A repeat for the same unit generation, target
and reason shall return the original UID. Opening a question does not require a fact change or a place in the journal's
card budget. A person can answer through the existing Edit path.

### Scenario: scoped-open-question
- Given: an agent unit with an eligible target and an installed question contract
- When: the agent opens a question and repeats the same call
- Then: both calls return the same UID and the graph holds one open question authored by the agent

### Scenario: question-refused
- Given: a target outside the unit's scope, free text in the call, or a lost claim
- When: the agent asks to open a question
- Then: the host refuses and writes no question

## Requirement: budget — The journal is bounded and states what it left out
An attempt's journal shall hold at most 300 records and 128 KiB of UTF-8, the exchange record's own bounds, and a
record that does not fit shall be left out while the attempt states the number of records left out. The journal shall be
written in one transaction of the graph's one writer, through the protected kinds and the writer every other fact goes
through, and no record of it shall be written per card.

### Scenario: budget-stated
- Given: a turn whose plan holds 400 steps
- When: its journal is written
- Then: the attempt holds 300 records and states that 100 were left out

## Requirement: best-effort — A lost journal changes nothing else
The journal shall be admitted only while the claim still holds the unit: the writer shall ask whether the attempt is
current before it writes, fence it before its commit, and roll back only its own transaction when either the claim is
gone or the write is refused. A lost journal shall leave the unit's facts, its committed-operation count, its outcome,
its loop breaker and the queue's settlement exactly as they stood. A write failure or a claim lost at the fence produces
a diagnostic with a fixed cause and no input text. The
journal shall not be a copy of `system.progress`, which stays the run's short record of state.

### Scenario: lost-claim-writes-nothing
- Given: a turn whose journal was written once, and its claim lost to the queue
- When: the journal is written again
- Then: the attempt holds the records of the first write and no others, and the caller is told nothing

### Scenario: no-journal-without-an-agent-turn
- Given: a unit whose plugin has no agent part, or a run that states no journal writer
- When: the unit runs
- Then: no attempt and no record is written for it
