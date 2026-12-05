# A selected schema source the read did not reach is stated as a problem of the unit

Change: madarch-47vw.29
Base: 408cec3cd1a0f4f3908fe29389fd19cc25ed72fa
Tasks: madarch-47vw.29
Kind: no-behavior

## Intent

The database reader (`plugins/db-schema`) selects the code files its patterns match and reads each file's text through
the host. Two boundaries could stop a file there without saying so: the graph's `blob` value for the file came back
empty, or the host refused the read with a reason of its own. The reader dropped such a file and answered `complete`
over the rest, so a fill that read none of its sources looked successful and the wiki showed a database catalogue with
nothing in it (ALX-2871, ALX-2890): four units issued eight file listings, no host read at all, and answered `complete`
with 1 330 bytes and no problem naming them.

A selected file whose text was not read is now a problem in the unit's own `problems` list — the repository, the
repository-relative path, line 1 and the cause — and the unit ends `partial`. The causes are told apart:

- `the graph read returned no blob for this file, so its text was not read` — the graph's value lookup answered nothing
  for the file in this read's slice; it does not claim the store holds no opinion, and no host request was made.
- `the host refused this file's text: ` followed by the host's own message — the request was made and the host refused it.
- `the host returned this file as binary, so its text was not read` — the host answered, and its answer carries no text.

The same file selected by two patterns is stated once: one `Set` per unit holds the places already stated, so the
account grows with the number of files and never with the square of it. The cause of a partial answer no longer repeats
the place list — the list lives in `problems`, which the core reads at `src/fill/plugin-turns.ts:1446` and writes into
the producer outcome as `problems` and `reason`.

## Out of scope

Why the preserved graph of the acceptance product answered no `blob` for files whose own file facts name one: that
needs the same boundary observed on that product's fill with this statement in place, and it stays tracked as
madarch-47vw.27. The graph's value lookup, the file listing, the host's read protocol and the large-source fact emission
another change is repairing (madarch-47vw.28) are untouched here.

## Rationale

The acceptance run could only guess between an unavailable value and a refused read, because both ended in the same
silence (`docs/decisions/0037-reads-by-repository-and-blob.md` names the read as the host's, by repository and blob).
Stating the cause costs one problem per file that the reader already fetched from the graph and then dropped, and it is
what tells a person, and the next diagnosis, which boundary failed. Raising a problem rather than failing the unit keeps
the other files' facts: a file the host cannot read still leaves the rest of the schema standing, and `partial` already
carries that meaning to the fill.

## Preserved contracts

- fill-orchestrator/completion: test — a run finishes with what its units covered, and a unit's answer states what it could not read; the reader names the sources it dropped instead of answering complete over none of them, and the tables, columns, indexes and foreign keys the readable sources answer are unchanged.

## Coverage

- fill-orchestrator/completion: test

## Where it is seen

Kind: internal
Place: a product's fill and the producer outcome its run records for the database reader's units
Reason: the change adds no screen, route, string or control: the database pages, their diagrams and the fill's
  selection are the ones the requirements already place. What changes is the answer a unit gives when it could not
  read the sources it selected, so the record of what a person now sees is the unit's stated problems in the run.

1. A product whose selected sources the graph names but cannot answer a blob for is filled: the database unit ends
   `partial`, its `problems` name every such file with its repository, path, line and cause, and the fill is not
   reported as a successful empty catalogue.
2. The same product with every source readable publishes its tables as before, the unit ends `complete` and states no
   problem.

## Acceptance evidence

The bounded historical check of ALX-2915 ran on a disposable copy of the store the failed acceptance fill left behind:
four recorded plugin reads name `src/adapters/schemas/history.ts` (one per database unit, sequence 2, 100 to 128 lookups
each), and each answer replayed from that copy hashes to the membership the fill recorded for it (4 of 4 match). In
every one of them the graph's `code.file.blob` lookup for that file answered `{ok: true, value: null}`: the request was
made and the graph read returned no blob, which is the case this change now states, and not a host refusal. Why the file
carries a current blob opinion in the same store while that read's slice returned none stays madarch-47vw.27.

## Changes to requirements

None.

## DONE WHEN

- A selected file whose `blob` the graph read did not return is a problem naming the repository, the path, line 1 and
  that the graph read returned no blob, and the unit ends `partial`.
- A refused host read is a problem naming the repository, the path, line 1 and the host's own words, distinguishable
  from the absent-value case.
- A file selected by two patterns is stated once, and the unit's cause does not repeat the place list.
- A unit whose every selected source was unread is never a successful empty answer: it ends `partial` with a problem
  per file, and the producer outcome says so instead of `completed`.
- The answer a mass failure produces stays below the host's 1 048 576-byte message bound, measured on a fixture larger
  than the repository the acceptance reads.
