# A fill's bounds count the tokens a run added, and the grader accepts any source that confirms a fact

Change: ALX-3869
Base: 4c9668fee9ceba3990e167b6daaae9f9503e4ba8
Tasks: ALX-3869
Kind: behavior

## Intent
Two readings of a fill's own evidence were wrong on the live evaluations of 12.12.2026.

The meter counted the provider's whole report against the run's cap and its unit-share, so a turn that re-read a large
cached conversation stopped a healthy run: GigaChat #2 estimated 253,741 tokens of its 300,000-token share and then
reported 905,473, of which 870,948 (96.2 %) were cache reads the provider re-sent, and the run was cut at the 600,000
token cap for tokens it never added. Before a report arrived the meter also charged the whole conversation on every
`toolCallId`, which stops a reading turn on the size of what it read rather than on what it spent.

The grader of the training fixture's reference v4 looked for an entity's place in one field only — name, then
definition, description, identifier — and took the first citation that checked out. A term confirmed in its definition
was therefore an extra when the graph cited its name line for something else, although `SCORING.md` says to cite any of
the listed evidence locations for the same fact.

A run's bounds now count new tokens: what a report states as input, output and cache writes, plus the estimate of a turn
still in flight, which is the text it streams and each answer madarch served, once. A cache read stays in the record the
reader sees and counts toward no bound. The grader keeps every citation the pinned commit confirms and matches a fact
when any one of them overlaps the reference's evidence.

## Out of scope
- The shape of the provider's usage report, the `agent-usage` graph kind, its store and the run card: the fields are the
  ones ALX-3836 landed, cache reads included.
- The soft pause after N tokens: it keeps counting provider-confirmed new tokens, as PR #645 made it.
- The fixture, its answer key and its `SCORING.md`, and the reference's own evidence lines.
- The live evaluations themselves: they are the owner's to run.

## Rationale
A bound exists to stop a run that spends more than a person allowed. A cache read is the context the provider re-sent,
billed at a fraction of an input token, and a bound that counts it stops the run on the length of the conversation
instead of on the work it added (owner's decision, 2026-12-12, ALX-3855). The estimate in flight is new material only:
the text a turn streams and the answers madarch itself served, charged once each — never the whole context a later
request carries, which is the provider's cache to bill and was the blind per-call estimate that cancelled healthy
turns.

The grader's job is to ask whether the graph holds the fact, not whether it holds it in the field the grader reads
first. Every citation is confirmed against the pinned commit — the commit, the range and the digest of the file's bytes
— so a source that confirms the fact counts wherever the graph stated it, and a stale or unmatched citation confirms
nothing.

## Preserved contracts
- fill-orchestrator/completion: a run stopped by a bound still ends `completed_partial` with what it covered, keeps
  everything it already published, and a stopped unit is worked again by a retry; the reason names the new tokens.
- product-wiki/logs: the run page still states the input, output, cache-write and cache-read tokens the agent reported,
  and the run still says when the cap stopped it.
- The fill's notice that its limit is near rides every tool answer outside the JSON answer: it is sent in the
  `x-madarch-note` response header and a client prints it apart from the answer it parses, so the data a caller reads
  from standard output stays the operation's own.

## Coverage
- fill-orchestrator/admit: test
- fill-orchestrator/completion: test
- intended-model/evidence: test
