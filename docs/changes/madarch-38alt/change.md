# One publication unit reads the catalogue's names once, not once per write

Change: madarch-38alt
Base: 3c7acb85c240972de4bca8711c7da522b9128755
Tasks: madarch-38alt
Kind: no-behavior

## Intent

A repeat fill on the stand (`fill-20261207T211503081Z`, 48 units, `wallMs` 416 s) recorded `graph.records.kind` 5 409
times for 217 s. `writeHints` (`src/graph/graph-writes.ts`) built the mention dictionary of a write by reading every
naming kind of the published manifest again — one `readKindAssertions` per kind on every entity write — and `manifestOf`
re-read the published catalogue for that write as well. Neither read depends on the write: both answer the graph as the
publishing transaction's own moment.

The dictionary of one publishing transaction is now read once, in one batched request of every naming kind at one
`clock_timestamp()`, and the transaction reads its catalogue once. A write that states a naming field of its kind is
taken into the unit's copy — its label, synonyms and domain replace what the read answered, and a label it renamed
takes back the words it no longer carries — so the hints of the write that follows are the ones the graph would answer
after it. A field a write names is the field's new value: a nullable field it clears is cleared, an emptied label keeps
none of the entity's words, and an entity the graph no longer names stays in the copy with the domain and synonyms it
holds, so a label stated later in the unit answers them. The copy is exact only for the writes that go through the
dictionary, so a retraction or a plugin's facts — which change what the graph holds without stating a name — drop it,
and the next write of the unit reads the graph again. Nothing is kept across transactions: the next unit, and every
other process, reads its own.

Measured on one publication unit through `put_entity`, a fixture of two naming kinds (box alx3150-b, 2026-12-10):

| entities written | statements before | statements after | naming-kind reads before | after | dictionary reads |
|---|---|---|---|---|---|
| 2 | 53 | 34 | 8 | 0 | 1 |
| 8 | 206 | 109 | 32 | 0 | 1 |

The transaction count of a unit is unchanged by this change: an agent's write is one operation, admitted and then
executed, so the transactions follow the number of writes the agent makes and not the number of their assertions.

## Out of scope

The number of transactions one unit's publication opens (madarch-38alt's second half): batching an agent's writes into
one transaction changes the per-batch acknowledgement `src/fill/agent-submit.ts` documents, which is decision 0039's
contract, and it is a question for the architect before any code. The fill's own partition inheritance (madarch-aljjs)
and the run screen's counters are separate cards.

## Rationale

The dictionary does not depend on the write: it answers the graph as the publishing transaction's own moment, so reading
it once for the transaction is the same answer bought once instead of M times, and the read is one request for every
naming kind instead of one request per kind. Merging the label of a write that follows the read keeps the write's own
self-suggestion and answers a renamed label by its new words, which invalidating the unit's copy would cost a read to
learn. A write the copy cannot merge — a retraction, a plugin's facts — drops it, because another source's opinion may
take the words over and a merge would answer what the graph no longer holds. Nothing is kept across transactions, so
another process's publication is never answered from a dictionary that stood before it.

## Preserved contracts

- graph-queries/as-of: every answer is for a time on both axes, and the mention dictionary is still read at one `clock_timestamp()` of the writing transaction, so a write's hints name the entities the graph held at that moment.
- server/serves-wiki: a write's answer carries the same hints, `scanMentionHints` result and code-point order, the same `authoredOnly` exclusion of immutable payloads, and the same `kind.naming.label`/`synonyms`/`domain` fallbacks with `kind.title` where the manifest declares no naming slot; no page, query or write answer changes.

## Coverage

- graph-queries/as-of: test
- server/serves-wiki: test

## Where it is seen

Kind: internal
Place: a run's trace, and the store's statement counts held in `.architecture/sql-budgets.json`.
Reason: nothing a person reaches changes — a write's hints are the same, and the change removes statements nobody saw rather than adding a surface. What is seen is the cost: one dictionary read for a publication unit instead of one per write.

1. An engineer opens a fill's trace and reads one publication unit: the number it spent on the mention dictionary is one `graph.graph-writes.writeHints` span with the naming kinds it read as one batch, and no `graph.records.kind` read of a naming kind appears per write.
2. The engineer runs `bun run check:sql-budget`: the two `graph.write.mention-dictionary` entries hold their numbers, and the eight-entity number exceeds the two-entity one by the writes alone.

## Blocking questions

None.

## Design and decisions

The dictionary hangs on the transaction object (`WeakMap<OuterTransaction, …>`), as the published catalogue now does: a
transaction that publishes several entities reads both once. The label a later write states is merged from that write's
own values rather than read again, which is exact for the fields the write states and for the words it replaces.

## DONE WHEN

A publication unit's mention dictionary costs one batched read of the naming kinds whatever number of entities the unit
writes, the hints of every write are the ones the graph answers at that moment, and the sql-budget entries hold the
number.
