# Entity authoring

Capability: entity-authoring

## Purpose
A person authors an entity through its kind's declaration and reads it back: the person creates, edits, reads and
withdraws one entity of a kind the product lets people author, and the engine answers with the entity's fields and the
record it was made from. The identity a person reads is the entity's own, and the words a person wrote to ask for it stay
beside the interpretation, unchanged by every later edit.

## Requirement: identity — Every entity has one identity, read and typed as its shortest unambiguous prefix
When a person creates, reads or withdraws an entity of a kind their product lets them author, the engine shall name that
entity by the one identity the store holds for it — an identity made without a central number authority or a shared
counter, so an entity created offline and alone carries an identity as good as any other. The machine-local node id the
store keeps shall never leave the store or stand in an answer. Which value the store makes an identity from is the
graph's own model and not this rule: a keyless entity's is a random 128-bit value, and a person-created entity's is still
the engine's hash of its kind and natural key, so its identity follows its key today. An id made at birth that a rename
keeps is a separate decision about that model and is not stated here.

A person shall see and type that identity as the shortest prefix of its hexadecimal digits that no other identity of the
product shares, written after the product's prefix and a hyphen, as git abbreviates a commit. The prefix shall be
computed over every identity of the product, including the identities of withdrawn entities, whose identity persists, and
shall grow by one digit whenever another identity shares it, so an abbreviation that named one entity never starts naming
another. A reference shall be read in the product's form or as the bare hexadecimal digits a person copies, in either
case, and shall name exactly one entity. A prefix more than one identity shares shall be refused, and the refusal shall
name every candidate; the engine shall never choose one of them. A reference that names nothing shall be refused as not
found, and a reference that is not hexadecimal shall be refused as malformed.

### Scenario: two-creators-never-meet
- Given: two creators that make entities with no shared state between them, at one frozen instant of the clock
- When: each creates entities with an identity the store makes for it
- Then: every identity is unique across both creators, every one is 128 bits, and none depends on the clock to differ from the other's

### Scenario: prefix-grows-on-collision
- Given: two entities whose hexadecimal digits begin alike, and a third that shares more of them
- When: each entity's identity is written as its shortest unambiguous prefix
- Then: the prefix reaches the first digit where the two differ, stays at its shortest length for an entity no other identity shares, and lengthens again when a withdrawn entity's persisted identity shares it

### Scenario: ambiguous-prefix-refused
- Given: two entities whose identities begin with the same digits
- When: a person reads an entity by that prefix
- Then: the read is refused as ambiguous and the refusal names both candidate ids in code-point order, while a full id, a full uid or a longer prefix names exactly one entity, and a caller that names no product is answered without the hyphen

## Requirement: original-request — A person's request is kept verbatim beside the interpretation it was read into, and its clarifications beside it
When a person writes words with a create or an edit, the engine shall record those words on the operation of that write,
once, and shall keep them as the UTF-8 bytes they are: the same code points, the same whitespace and the same line
endings, never normalized, trimmed or re-encoded. The record shall carry the words, the sha-256 of their bytes, their
length, the principal that wrote them and the time the store recorded them, all read back from the assertions the write
made, and it shall be JSON as the caller receives it: no buffer shall travel in it. The item's own declared fields shall
hold the editable interpretation beside it.

An edit of the interpretation shall be an operation of its own and shall never change the request that created the item; a
clarification shall append another operation with words of its own, and shall never rewrite words already recorded. The
engine shall refuse a second statement of one operation's words and the withdrawal of them, naming the operation and the
reason, and nothing of the refused write shall stand.

A read of one entity shall answer the request beside the entity's fields and, beside it, the clarifications in the order
the store recorded them, each with its words, its sha-256, its length, its author and its time. It shall answer no request
for an entity a plugin, an agent or a migration created without words, and the clarifications of such an entity shall be
answered as they stand. Text the store cannot keep exactly — an unpaired surrogate, which every encoder replaces, and
U+0000, which PostgreSQL text cannot hold — shall be refused before it reaches the store, naming the character that breaks
it, and nothing shall be written. A record whose words were stated twice or withdrawn shall be refused rather than shown
as the person's request.

### Scenario: request-survives-interpretation-edits
- Given: an entity created with words that carry a mixed script, an emoji, carriage returns and runs of spaces at both ends
- When: the entity's fields are edited twice, once by the same person with words of their own
- Then: the request read back holds the same code points and the same bytes, and the same digest, author and time as before the edits, and the request is still the one the item was created with

### Scenario: no-request-without-words
- Given: an entity created without words, and an entity created with words and edited later
- When: each is read
- Then: the first answers no request, and the second answers the words it was created with, not the words of the edit

### Scenario: clarifications-append
- Given: an entity created with words of its own, and two later edits that each carry words
- When: the entity is read
- Then: the request still holds the words of the creating operation, and the two clarifications come back after it in the order the store recorded them, each with its own author, time and operation

### Scenario: request-words-never-rewritten
- Given: an entity whose creating operation states the person's words
- When: a write states different words on that operation, or withdraws them
- Then: the write is refused with the operation and the reason named, nothing of it stands, and a read answers the words the person wrote

### Scenario: unrepresentable-words-refused
- Given: words that hold an unpaired surrogate, and words that hold a U+0000
- When: a person creates an entity with them
- Then: each write is refused as malformed with the character named, no entity is created, and the text never reaches the store as a replacement character or a driver error
