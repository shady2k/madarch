# A final reconcile's structural reads and compatible retractions travel as the batch it was given

Change: graph-retraction-batches
Base: 79bf0af93cc7cdf47ffc347b91a530f57d6e41cb
Tasks: madarch-bwk09
Kind: no-behavior

## Intent

A plugin's final reconciliation hands one writer call every group of the batch: the groups whose retirement a
`restrict` role or another source's standing edge holds, and the groups to write. The architecture audit
(ALX-3156, item 4, row 3) found the batch taken apart again in four places, each paying a statement per item:

- a selected-field withdrawal re-entered the assertion writer once per property (`removeSingleEntity` in
  `src/graph/write.ts`), so a withdrawal of four fields sent four whole admissions;
- every edge removal resolved its two ends with a locked read and its edge with a lookup of its own
  (`publishDrafts`), so a group of three removed edges sent three structural reads;
- the final variant asked every group's preconditions with a read of its own (`checkPreconditions` in
  `src/graph/operation-host.ts`, three statements per group), although the groups of one batch are decided
  independently;
- `readEndpoints` answered a batch of references in one read, but a reference the writer refused an identity for
  was dropped to the end of the answer, so a caller could not pair every answer with the draft it asked about.

The same answers now cost the batch one read:

- `removeSelectedFields` answers the selected-field withdrawals of a segment of one batch from one locked
  endpoint read and one admission where field checks can share it. Scoped withdrawals and withdrawals with
  evidence checks retain individual admissions in input order. `removeEntities` groups adjacent withdrawals of the same kind: a
  whole-retirement run keeps `removeIndependentEntities`, a selected-field run takes the new one, and a person's
  own withdrawal or one that names `$exists` keeps a pass of its own, because a later draft's endpoint is then
  read after it.
- `resolveEdgeRemovals` resolves the ends of every removal in the batch with one locked read and the edges with
  one lookup. References named by UID share a read of their stored keys and parent identities before
  identity and scope validation. A fill-control end keeps its own read, because its activity is the fill's current state rather than
  the graph's. Each edge's own stream is still withdrawn by `withdrawEdge` under its own permission and scope
  check.
- `readEndpoints` answers one position per requested reference, a refused identity included, so every caller
  pairs an answer with its draft and the first refusal is named where it stands.
- `context.beginPreconditions` reads the terms of the whole batch once: every group's stated revisions and
  source-scoped stream positions, and one locked read of every subject they name. `terms.check` answers a group
  from that read; a group whose subject an earlier group of the batch wrote is asked again with its own read,
  which is what asking group by group after each write answers. A group keeps its own validation error until it
  is reached. After a vertex retirement or a publication with key edges, later groups re-read all their terms to
  account for incident-edge, cascade and key-edge effects.

## Out of scope

- The other reads of the audit: the single-file read (ALX-3165), the fill's predecessor snapshot (ALX-3167),
  applicability marks and their cascade (ALX-3168) and the statement-budget gate (ALX-3166), which landed as
  PR #536.
- A `dataloader` dependency: the repository already carries the per-transaction batching this work needs
  (`readEndpoints`, `resolveEntityRefs`, `blockedRetirementsByGroup`), and a library would not coalesce more than
  the batch already names.
- Batching the per-edge stream withdrawal of `withdrawEdge` into one admission: it would change the per-edge
  `written` count the batch receipt records when one group names the same edge twice.

## Rationale

The audit named both halves: group structural resolution and compatible retractions, and coalesce repeated reads
per request or run only — never process-wide, because a shared cache changes visibility. This change uses the
writer's own batched read and the operation host's per-transaction state for that coalescing: the batch's terms
live in the transaction they were read in and are discarded with it, and a group the transaction's own write has
passed is re-read instead of cached, so a group decided from a stale read still refuses.

Measured on the writer's own fixtures (box `alx3151-t0`, statements per call as the counter of
`test/sql-statements.ts` records them, and the writer's own spans for the endpoint reads):

- a selected-field withdrawal of four properties sent 15 statements before and 5 after, where the single-property
  withdrawal sent 6 before and 5 after;
- two subjects whose two fields one group withdraws sent 17 before and 5 after;
- the terms of five reconcile groups sent 15 statements before and 3 after, and answering those five groups from
  the batch's read sent none until a group has to be read again;
- the ends of three edge removals were resolved by 12 endpoint reads before and by one locked read after.

`no-behavior`: every refusal and every written fact stays the one the one-at-a-time path gave —
`MISSING_ENDPOINT` for an endpoint the graph does not hold or does not hold active, `SOURCE_FORBIDDEN` for a
field outside the authenticated scope, `FORBIDDEN_SOURCE` for a property the producer may not retract,
`TARGET_MISSING` and `REVISION_CONFLICT` for a precondition the graph has left behind, the same order of
retractions within one admission, and the same retraction streams a source owns.

## Preserved contracts

- model-history/replace: the retractions of a reconcile still close only this source's own streams, leave other sources' statements standing and update nothing in place.
- model-history/sources: the graph stays the union of its sources, and a subject another source holds is still refused to this source rather than overwritten.

## Coverage

- model-history/replace: test
- model-history/sources: test

## Where it is seen

Kind: internal
Place: the writer call a plugin's final reconciliation makes; no page, command, request or log presents it
Reason: the change moves no visible fact — the same subjects, values, retractions and refusals are written, only in fewer statements — so nothing a person reaches changes.

1. A maintainer reads this tree's reconcile tests: a multi-group reconcile and a multi-property withdrawal send the batch's own statements, and the graph holds exactly the facts the one-at-a-time path wrote.

## Blocking questions

None.

## Changes to requirements

None.
