# A work item's id is its shortest unambiguous prefix, and its request stays verbatim

Change: madarch-h8j25.2
Base: d6c81d00be0f8e4f586f370b3d7d8ad036f9954b
Tasks: madarch-h8j25.2
Kind: behavior

## Intent
The tracker's first two guarantees (Q1.1 and Q1.5 of `docs/vision/tracker-decisions-2026-11-08.md`) reach the code that
writes and reads an entity. The store already gives every entity one identity, and the words a person wrote are already
recorded on the operation of their write — but the rule that turns an identity into the id a person prints and types lives
as one expression inside the authoring function, and nothing reads the words back: an item's page cannot show the request
it came from. This change states that rule and that record, and nothing about which value an identity is made from: a
person-created entity is still named by the engine's hash of its kind and natural key, and an id made at birth that a
rename keeps is a separate decision about the graph's identity model, not this change.

This change gives both a named owner. `src/graph/entity-id.ts` holds the one rule for the id a person reads: the shortest
prefix of the uid no other identity of the set shares, with the product's prefix, and the same rule read back — a prefix
two identities share is refused with both named, never guessed. The set is one kind's identities today, because that is
the set the authoring request writes among; a product-wide resolver is T4's, and the module keeps taking the set as an
argument so it needs no change then.

`src/graph/person-request.ts` holds the person's original request: the words as the UTF-8 bytes they are, with their
sha-256 and length, the person who wrote them and the time the store recorded them, read back from the operation that
created the item, and the clarifications of every later operation that wrote it, in order. A read of an item carries the
request and its clarifications beside its fields, so the record is JSON as it is — the words' buffer never leaves the
module. The writer refuses a second statement of one operation's words and their withdrawal (`IMMUTABLE_REQUEST`), and
text the store cannot keep exactly — an unpaired surrogate or U+0000 — is refused at the write instead of being stored as
something the person did not write.

## Out of scope
- The identity a person-created entity is born with: today it is `keyUid`'s hash of the kind and natural key, so a rename
  of a title that is the key changes the identity. An id made at birth that a rename keeps needs the natural-key lookup
  `ensureVertex` gets from a derived uid to be redesigned; it is a decision about the graph's identity model and is
  stated elsewhere.
- The queue, priorities, reservations and the surfaces of the tracker (`madarch work`, the wiki pages, MCP): this change
  states the identity and the request record they will read.
- Statuses and transitions, and the link rules: they are another task of the same stage.
- The item's conversation: the request and its clarifications are the person's words with the operation each was said
  on; the thread of comments and questions around them is another task's.
- The catalogue's kinds and their fields: the request is the person's words on the creating operation, not a field of the
  interpretation, so no kind declaration changes.

## Rationale
An identity a person reads must be one rule and one owner: the id printed on a page and the id typed back have to agree,
or a person copies an id that does not resolve. The prefix is computed over every identity of the product, withdrawn ones
included, because a withdrawn entity's identity persists and an abbreviation that was unambiguous must not start naming
another entity.

The request and the interpretation are two records because they answer two questions: what the person said, and what the
team understood. The graph already keeps both apart — a person's words are stated on the operation of their write, and the
item's fields are assertions of their own operation — so the record is read, never copied into a second place that could
drift. A clarification is the same rule applied to a later operation: it appends words and never edits the ones already
recorded. A driver that meets text UTF-8 cannot carry replaces it silently, and PostgreSQL text refuses a NUL outright;
a request is what the person wrote, so such text is refused with the character that breaks it rather than stored as a
replacement character or a driver error.

## Changes to requirements
- entity-authoring/identity: added, "Every entity has one identity, read and typed as its shortest unambiguous prefix".
- entity-authoring/original-request: added, "A person's request is kept verbatim beside the interpretation it was read into, and its clarifications beside it".

## Preserved contracts
None.

## Coverage
- entity-authoring/identity: test
- entity-authoring/original-request: test

## Where it is seen

Kind: internal
Place: the entity read of the product API (the authored entity address of one kind and id) and of the `madarch entity show` command, and the tests that check both
Reason: no page shows the request yet — the tracker's surfaces come with the next tasks of this stage; the rule is seen in the answer of the API, in the command and in the tests

1. A person creates an entity with words of their own, edits its fields twice with words each time, and then reads it: the answer names the entity by its shortest unambiguous prefix, carries the request's words, digest, length, author and time unchanged, and carries the two clarifications in order with their own authors and times.
2. A person types a prefix two entities share: the read is refused with both ids named, and a full id or a longer prefix names exactly one.
3. A caller prints the read as JSON: the request and its clarifications parse as they stand, with no buffer among their fields.

## Blocking questions
None.

## Design and decisions
`src/graph/entity-id.ts` owns the identity a person reads: `shortestUid` (the shortest prefix no other identity of the
product shares), `entityId` (the product's prefix, a hyphen, then the shortest prefix), `referenceHex` (the product's own form and the bare hex a person
copies), and `resolveEntityId`, which answers exactly one uid or throws `EntityIdRefusal` with its status and its
candidates in code-point order. `authored.ts` delegates its display and its resolution to that module, so the id a page
shows and the id a person types cannot drift apart; the refusal's `reason` is stated again in the caller's place, so the
message keeps one file and line.

`src/graph/person-request.ts` owns the request: `requestBytes` (the UTF-8 bytes, refusing an unpaired surrogate and
U+0000), `personRequest` (the record: text, sha-256, length, author, time, operation — the buffer stays inside the module
so the record is JSON) and `personWordsOf`, which reads the words of the operations the caller's own history already names
— one statement for the request and its clarifications — refuses a record whose words were stated twice or withdrawn, and
answers the clarifications in the order the store recorded them. `authoredEntity` checks the words with `requestBytes`
before writing them, passes the creating operation and the history it already loaded, and answers the record beside the
entity; `write.ts` refuses a second statement of `system.operation.words` and their retraction (`IMMUTABLE_REQUEST`).

The identity set is the kind's own today: `authored.ts` reads the identities of the kind it writes, so two kinds can
print the same id until T4's product-wide resolver — the surface that receives a reference without a kind — passes every
identity of the product. `entity-id.ts` takes the set as an argument, so that resolver changes nothing in it.

## Acceptance evidence
Read in the box `alx3536-id` (agent-linux-02, 4 vCPU, bun 1.4.2) on a clean copy of `main` `d6c81d00b` carrying this
change's files: `bun run check` clean (tsc, the architecture check, the UI, i18n, catalogue, workflows, slow-test,
quarantine, test and SQL-budget checks); `bun test --timeout=60000 ./test/entity-id.test.ts ./test/person-request.test.ts
./test/entity-cli.test.ts ./test/authored.test.ts` — 29 cases, all pass.

## DONE WHEN
A read of an entity answers its id as the shortest prefix no other identity of its kind shares, and the person's request
— words, digest, length, author and time — unchanged by every later edit of the interpretation, with the clarifications of
those edits beside it in order; a prefix two identities share is refused with both named; the words of the creating
operation cannot be stated again or withdrawn; and text the store cannot keep as written is refused before it reaches it.
The identity an entity is born with is unchanged by this change.
