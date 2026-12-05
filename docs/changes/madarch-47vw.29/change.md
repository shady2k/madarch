# A selected schema source the read did not reach is stated, its answer is bounded and its reason is safe

Change: madarch-47vw.29
Base: 5293f8f545873631d377ba0852d5f9328fd79272
Tasks: madarch-47vw.29
Kind: request

## Intent

The database reader (`plugins/db-schema`) selects the code files its patterns match and reads each file's text through
the host, by the repository and the blob the graph names (decision 0037). Two boundaries could stop a file there without
saying so: the graph's `blob` value for the file came back empty, or the host refused the read with a reason of its own.
The reader dropped such a file and answered `complete` over the rest, so a fill that read none of its sources looked
successful and the wiki showed an empty database catalogue (ALX-2871, ALX-2890).

A selected file whose text was not read is now a problem in the unit's own `problems` list — the repository, the
repository-relative path, line 1 and the cause — and the unit ends `partial`. The causes are told apart:

- `the graph read returned no blob for this file, so its text was not read` — the graph's value lookup answered nothing
  for the file in this read's slice; it does not claim the store holds no opinion, and no host request was made.
- `the host refused this file's text, so it was not read` — the request was made and the host refused it. The host's own
  words are not repeated: they can carry a product's absolute path and an OS error, and the reader-facing reason names
  the place and the boundary instead (the host's account stays in the run's diagnostic journal).
- `the host returned this file as binary, so its text was not read` — the host answered, and its answer carries no text.

The answer that carries these places is bounded at its producer: the whole JSON-RPC end message — envelope, the id it
answers by, the unit id, the places and the end — is weighed in UTF-8 bytes against the host's 1 048 576-byte
one-message bound, and the places that do not fit are counted in the end's cause, never dropped in silence. One file
selected by two patterns is one place, not two; the places are ordered by repository and path in code point order, then
by line and by words, so which of them fit never depends on the order the patterns met them in.

## Out of scope

Why the preserved graph of the acceptance product answered no `blob` for a file whose own file facts name one: that
needs the same boundary observed on that product with this statement in place, and it stays tracked as
madarch-47vw.27. The graph's value lookup, the file listing, the host's read protocol and the large-source fact emission
another change is repairing (madarch-47vw.28, ALX-2924) are untouched here. No projection is added to
`/api/problems`: the run's own history is where a reader finds what a producer could not read.

## Rationale

The host reads one plugin message per line and stops the whole plugin over a line past 1 048 576 bytes
(`src/plugin/host-limits.ts`), so a unit that stated a million places answered nothing at all: the review of ALX-2923
measured 4 000 places with a legal 145-character directory segment at 1 143 040 bytes of the same envelope. The bound is
the host's own, not a new number of this plugin, and the omission is counted rather than hidden — an answer that fits no
place still ends `partial` with the whole count. The refusal wording is fixed because `src/plugin/host.ts` forwards the
reader's own text, which names the product's folder and the OS error; the run's history returns `reason` as it stands, so
the safety has to be decided where the place is stated.

Stating the cause costs one problem per file the reader already fetched from the graph and then dropped, and it is what
tells a person, and the next diagnosis, which boundary failed. Raising a problem rather than failing the unit keeps the
other files' facts, and the SDK already suppresses removals for a partial answer and never lets a finalizer treat one as
complete — so a source that stops being readable costs nothing that was published before it.

## Preserved contracts

- fill-orchestrator/completion: test — a run finishes with what its units covered, and a unit's answer states what it could not read; the reader names the sources it dropped instead of answering complete over none of them, the tables, columns, indexes and foreign keys the readable sources answer are unchanged, and a table published from a source that later became unreadable keeps its identity and its values.
- product-wiki/fill-history: request — the run history a reader asks for is unchanged in shape: `GET /api/fill-runs?run=…` answers the same run, its units and its producer outcomes, with `outcomes[].reason` stating the places the reader could not read.

## Coverage

- fill-orchestrator/completion: test
- product-wiki/fill-history: request

## Where it is seen

Kind: request
Place: `GET /api/fill-runs?run=…`, the run-history route a reader already asks for, in `outcomes[].reason` for the
  database reader's producer outcomes

1. A product whose two sources state one table each is filled once: both tables are published, the unit ends `complete`
   and states no problem.
2. The second source changes and the first stops being readable: the next fill keeps the first table with the identity,
   the values and the columns it had (the column its unread file gained is not invented), publishes the changed second
   one, and the run's history names `app/src/<first>:1` with the refusal cause and no machine path, no OS error. The
   unit's end is `partial`, the producer's outcome is `completed`, and the run's own state is what it was.
3. Both sources stop being readable: nothing is retired, the reader's outcome `abstained` with `produced: 0`, and the
   history names both places — one refused, one binary — each with its own repository-relative path and line.
4. A mass failure of 4 000 places with legal long paths answers under the 1 048 576-byte bound; the places that fit are
   stated in the reader's order and the end's cause counts the ones that did not (measured on the fixture: 3 668 stated
   and 332 omitted, 1 048 525 bytes). A place the answer has no room for at all is still counted, and the unit never
   ends `complete` over it.

## Acceptance evidence

The bounded historical check of ALX-2915 ran on a disposable copy of the store the failed acceptance fill left behind:
exactly four recorded plugin reads name `src/adapters/schemas/history.ts` (one per database unit, sequence 2, 100 to 128
lookups each), and each answer replayed from that copy hashes to the membership the fill recorded for it (4 of 4 match).
In every one of them the graph's `code.file.blob` lookup for that file answered `{ok: true, value: null}`: the request was
made and the graph read returned no blob, which is the case this change now states. Nothing is concluded here about what
the run's other reads did, and why the file carries a current blob opinion in the same store while that read's slice
returned none stays open in madarch-47vw.27.

## Changes to requirements

None.

## DONE WHEN

- A selected file whose `blob` the graph read did not return is a problem naming the repository, the path, line 1 and
  that the graph read returned no blob, and the unit ends `partial`.
- A refused host read is a problem naming the repository, the path and line 1 with a fixed refusal cause that is
  distinguishable from the absent-value case, and the answer carries neither the host's absolute path nor its OS error.
- A binary answer states its own cause, apart from both.
- A file selected by two patterns is stated once, in code point order of repository and path, whatever order the patterns
  or the graph listed it in.
- The unit's whole end message, weighed as the host weighs it, stays within the host's 1 048 576-byte one-message bound
  for a mass failure, and the end's cause counts the places it omitted (`stated + omitted = every place`).
- A place the answer cannot hold at all is counted, and a unit that read nothing never ends `complete`.
- A table published from a source that later became unreadable keeps its identity, its values and its columns across the
  run, while a changed readable source's facts are published, and the run's history names the unread place safely.
- A fill that reads none of its sources retires nothing and records no completed producer outcome.
