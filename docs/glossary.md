# Glossary

What madarch's words mean. Specs, issues, code and conversations use these
names; a word under _Avoid_ is not used for the concept.

## Domain terms

**Graph**:
The complete state madarch keeps for one organisation's system: the intended
model, every fact from every source with its times, and the relations derived
from them. A graph is built from the sources it lists. In the MVP a server
holds one graph per repository sent, each listing that one source; a graph
listing a product's several repositories comes with `live-graph` (decision
0013, amended 2026-09-30).
_Avoid_: landscape, workspace, model (for the whole)

**Entity** (ru: сущность):
One thing in the graph: the file `src/graph/write.ts`, the repository madarch,
the task madarch-64o5.65, a decision, a glossary term, or a kind itself.
Every entity has a stable id, is of one kind, holds its values
as the opinions of the producers that stated them, and has its own page:
everything the wiki shows is an entity (decisions 0034, 0036).
_Avoid_: record, instance, item

**Reference** (ru: ссылка):
One entity naming another: the file `src/index.ts` names the repository it lies
in, a transition names its two states, a comment names its author. A reference
is always an edge of the graph between the two vertices, declared as an edge
kind in the catalogue with its direction, how many it allows and its words in
both languages; it is never text or JSON in a field, so its target exists, its
other side shows on the target's page, and a misspelt name cannot be stored
(madarch-64o5.74; owner, 2026-11-15). A value that names nothing — a path, a
count, a date, a status — is a field, not a reference.
_Avoid_: pointer (ru: указатель), link field, reference field

**Value type** (ru: тип значения):
What a field's value must be, declared once in the catalogue's library of value
types and reused by the fields of any kind and inside JSON Schemas: text,
number, date, yes/no, a value of a set, or a format such as IP address, e-mail,
URL or version, checked by the format's standard check or a regular expression
declared in the type. A value that does not fit is refused, naming the field
and the value. A JSON field always declares its JSON Schema (madarch-64o5.74;
owner, 2026-11-15).
_Avoid_: datatype (in prose), format (for the whole type)

**Synonym** (ru: синоним):
Another name of an entity — «мадарч» for madarch — kept on every entity beside
its name; names and synonyms make the dictionary by which the writer finds an
entity named in text without a reference (madarch-64o5.74, madarch-64o5.120).
_Avoid_: alias (in prose)

**System kind** (ru: системный вид):
A kind built into madarch itself rather than declared by a product: run, unit,
event, agent usage, operation, problem, person, role, plugin, setting, kind. It
ships with the engine, is created at install, cannot be deleted by a product, is
updated with its data migrated when madarch is updated, and may later be
extended by a product whose kind inherits it (madarch-64o5.74; owner,
2026-11-15). It is the engine's own vocabulary, not product data.
_Avoid_: built-in type, core kind

**Run** (ru: запуск):
One fill of a product, started by a person from the wiki: a vertex of a system
kind with its state machine (going, pausing, paused, stopping, stopped, ended),
its units, their outcomes and its statistics — what was done and not done, the
tools called and how often, the tokens spent. Its event stream, traces and debug
logs stay outside the graph for a limited time (owner, 2026-11-15: «слово
"запуск" в качестве термина подходит»).
_Avoid_: прогон, fill run (in Russian text)

**Term** (ru: термин):
A concept of the product's language, not a word: a vertex with its definition
and the subject field it belongs to (a domain, later a bounded context). Its
name and synonyms are its labels; one word may label two concepts of two
fields — homonyms — and is then shown with its field in brackets: «запуск
(заполнение)», «запуск (CI)» (ISO 704, W3C SKOS; owner, 2026-11-15,
madarch-64o5.144).
_Avoid_: glossary word, entry

**Kind** (ru: вид; `kind` in code and manifests):
What the catalogue declares a product can hold: File, Repository, Commit,
Task, Decision. A kind carries its definition, its fields, its relations, the
kinds it derives from and the plugins that fill it; the starter catalogue
declares 520. Every entity is of exactly one kind (the file
`src/graph/write.ts` is of the kind File). A kind is itself an entity of the
graph, a catalogue entity (ru: сущность каталога), with its own page.
_Avoid_: entity type, type (outside the GraphQL schema)

**Publication fingerprint**:
A mark on the product's manifest catalogue that identifies the semantic inputs
of a completed publication: declarations, snapshots, starter values, contract,
product page, publication revision and engine version. It is a claim about the
graph, not just a hash of files. The mark is written in the same transaction as
every change it certifies. The fast path reads it under the same graph write
lock. One transaction is one publication generation.

**Intended model**:
What people and agents declare the architecture to be: elements, interfaces,
relations, zones, data categories, data entities, scenarios, environments and
architecture states (rules later), written as YAML in a repository's `madarch/`
folder.
_Avoid_: authored model, design model

**Element**:
A part of the system with a stable id: a person or role, an external system, a
domain, a system, a service, a module, a store, a broker. Elements nest through
a parent.
_Avoid_: node (reserved for the storage graph), component (a C4 level)

**Interface**:
A capability an element offers to others: an API, a topic, a table, a gRPC
service. Identified by its contract id.
_Avoid_: endpoint (that is where an interface is reachable)

**Contract id**:
The normalized identifier of an interface, such as `http::GET::/api/orders/{}`
or `topic::order-placed`, on which providers and consumers from any repository
and any tool meet.

**Relation**:
A dependency of one element on another, declared by its initiator, at any level
of detail. Views collapse relations to the elements they show.
_Avoid_: link, arrow, connection

**Interaction**:
A relation made concrete: one that names an interface or carries data
transfers. It has its own id (the relation's), by which flows, decisions and
evidence refer to it; the query engine keeps it as a node.

**Action**:
How the initiator of a relation through a topic or queue uses it: `send`
(publishes to a topic, sends to a queue) or `receive` (subscribes to a topic,
receives from a queue). The relation still goes from its initiator to what it
depends on, usually the broker; views label it by that role and draw it
dashed.
_Avoid_: direction (a data transfer's), publish or subscribe as its values

**Data transfer**:
Data moving within an interaction in one direction, forward or reverse, with its
data categories and the data entities it carries.

**Confidentiality**:
How restricted data is (for example public, internal, confidential). Separate
from its categories.

**Data category**:
What kind of data it is (for example personal, payment-card). Data can have
several.
_Avoid_: classification (ambiguous between the two dimensions)

**Data entity**:
One named piece of data that crosses a relation (a session id, a user's name),
classified by the model's data categories. `categories: []` is an answer: the
entity carries nothing sensitive.
_Avoid_: data field (a column of one table), attribute

**Zone**:
A boundary elements belong to other than their parent: a network segment, a
trust boundary, a regulatory scope. Its kind is a free word (`network`,
`trust`, `regulatory`). An element may be in several zones of different kinds;
it is in its parent's zones unless it adds, excludes or replaces them.

**Environment**:
A deployment of the system (test, preprod, production) in which interfaces have
concrete bindings; it may differ in zones and in which elements it has.
_Avoid_: stand (use environment)

**Architecture state**:
One point in a chain of states of the intended model, such as as-is, a
transition stage or to-be, ordered by `after`. An element or relation may start
or end at a state; with none given it exists in all of them.
_Avoid_: version (that is a commit of the model)

**Binding**:
How an interaction reaches its interface in one environment: the variable the
consumer reads and the value it has there (topic name, host, port).

**Flow**:
An ordered sequence of steps over the model's relations that tells one scenario
end to end. A scenario's main flow and each of its alternatives are flows; a
step runs over any relation, a bare dependency or an interaction.

**Scenario**:
One use case written in the model as an ordered walk over its relations: an
actor, the capability requirements it realises, a main flow of steps and
alternative flows that replace it from a step on. The model check resolves the
requirements it names; its diagrams, data flows and status are to be computed
from it rather than written, which the wiki's use-case pages bring.
_Avoid_: use case (the words around it, not the model's construct), user story

**Rule**:
A constraint the graph must satisfy, such as "payment-card data does not leave
the PCI zone"; evaluated on every change.

**View**:
A query over the graph that frontends render: a scope, a depth, filters and a
grouping, or a flow.
_Avoid_: diagram (a view rendered)

## Facts, sources and time

**Source**:
Where facts come from: a repository at a ref, read by one plugin at one version.
In the MVP, a repository whose compiled model is sent to the server, named by
its `origin` remote as host and path (`github.com/acme/shop`).

**Fact**:
One atomic statement a plugin makes about what it sees (`provides`, `consumes`,
`binds`, `resolves`, `observed`, `coverage`), with its source and times.
_Avoid_: observation (reserved for runtime facts), evidence (the facts behind a
derived relation)

**Evidence**:
The facts, with their files and lines, from which a derived relation was joined;
in the intended model, the text an agent read to write an element, an
interface, a relation or a data entity: a file, its lines, and the commit and
blob it was read at.

**Assertion** (ru: мнение):
One source's value for one property of a vertex or an edge — its existence
included — over a valid-time interval, with its language, layer, recorded time,
source and evidence; itself a vertex of the graph, append-only, never updated
(decision 0039, items 14 and 25). A property may hold several at once.
_Avoid_: opinion record, claim (a document's statement), fact (a plugin's
statement of the earlier model)

**Source stream** (ru: поток источника):
The history of one source's assertions for one slot: subject, property,
language, layer and source. Within it the last recorded assertion wins; across
streams the newest wins (decision 0039, item 25).

**Dispute** (ru: спор):
Different source streams holding different values for the same slot over
overlapping valid time; the writer opens an open question for it at write time.

**Resolution** (ru: решение спора):
A resolver's or person's judgement of a dispute: a resolution vertex with the
judged assertions, rationale and evidence, and the assertion it writes into the
disputed slot in the resolution stream.
_Avoid_: answer (closes an open question of the earlier model), pin

**Question state** (ru: состояние вопроса):
The writer's verdict on a dispute question, recorded as an assertion history on the
question vertex (decision 0039, item 27): `OPEN` while sources disagree, or while
the value shown differs from the one its latest resolution chose; `RESOLVED` while
a resolution matches the current candidates; `DISMISSED` when the disagreement
ended and nothing shown contradicts a resolution. Only `OPEN` carries the
«требует уточнения» badge.

**Resolution stream** (ru: поток решений):
The source stream of a principal's resolution source — a source with the role
`resolution`, distinct from that principal's ordinary source — so a resolution
never replaces or ends the principal's own edits. Only the writer writes to it:
from the judged segment's start, ended or retracted when the dispute changes
(decision 0039, amendment 2026-11-16).

**Stale**:
Said of evidence or a claim whose file has changed since the blob it names; the
text read then may no longer say what was written from it.

**Claim**:
One architectural statement a repository's document makes, with its verdict
from the code: confirmed, contradicted, stale, planned or unconfirmed.
_Avoid_: finding (a problem the model check reports)

**Proposal**:
An assertion inferred by an AI agent or a heuristic that is not accepted yet.

**Coverage**:
What a plugin read and what it could not; without complete coverage, a missing
fact is "not enough data", never absence.

**Valid time**:
When an assertion is true in the world. Each fact states its basis (commit time,
deployment time, observation window).

**Recorded time**:
When the graph held an assertion. Nothing is overwritten; a change closes one
version and opens another.

**Ingest**:
Reading one source at one ref and replacing everything that source asserts,
idempotently; the one operation that changes the extracted part of the graph.

**What-if overlay**:
A temporary replacement of one source's facts, used to check a pull request
without changing the graph.

## The system's own parts

**Command program** (`madarch`):
The command-line entry point that declares commands and dispatches them to the engine.

**Graph read command** (`madarch graph`):
A command that reads schema, matching entities, an entity by UID or entity text through the shared graph read port.

**Ready (daemon)**:
The daemon has run the plugin sandbox probe, stopped database servers left
by a crash, checked product manifests, and opened its listener. No public
socket opens before these start steps finish. The client confirms readiness
with the child's HMAC answer at `/api/daemon`, not its pid or start-phase file.
Catalogue publication may still be pending after the daemon is ready.

**Core**:
The logic that joins facts, derives relations, evaluates rules and answers
queries; it knows no source, transport or storage.

**Extraction plugin**:
A separate process that reads a source and emits facts over the plugin protocol.

**Renderer**:
The in-process code that turns views, computed by the query engine and named
from the compiled model, into text a frontend reads (Mermaid pages, a LikeC4
workspace). The server calls the same renderer for a view on request.

**Output plugin**:
A separate process that reads the compiled model and renders it (Mermaid,
LikeC4, a graph database). Not built yet; the renderer does this in process.

**Fact log**:
The append-only, bitemporal store of all assertions; the server's source of truth.

**Query database**:
The asynchronous SQL projection built from the fact log for graph traversals.
Local use runs on PGlite; server compositions inject PostgreSQL. It is
rebuildable at any time.

**Database owner**:
The one PostgreSQL-compatible database a process opens and lends where data is
kept — embedded PGlite on a laptop, a `pg` pool on a server — to the fact log,
the query database and, by decision 0027, the queue and the orchestrator's
tables. Its transactions can be passed to any operation of the adapters it
serves, so a write of one and a write of another commit or roll back together.

**Compiled model**:
The normalized JSON the server publishes (`model.json`); the contract every
frontend and agent reads.

**Architecture check** (`scripts/check/architecture/`):
The static gate of decision 0033: dependency rules over the import graph, the
fill's one entry point, no code unreachable from the production entries, and no
import of the retired surfaces. `bun run check` runs it.

**Review report** (`madarch/review.md`):
The Markdown beside a repository's intended model that says where it came from:
the claims and their verdicts, what no document mentions, the assignment table
and the problems.

**Assignment table**:
The review report's table that gives every tracked file of the repository to an
element, or excludes it with a reason; the deepest row covering a file decides.

**The model-writing skill**:
The agent skill that writes and updates a repository's intended model and review
report, documents first and confirmed in the code. It lives in the skill set,
installed under the guide's install contract (decision 0021 (d)), never in this
repository.

**Layer**:
A module element grouping a core's groups of modules when one page would hold
too many of them; a modelling choice, not a kind of element.

**Wiki** (`src/product-wiki/`, `wiki/app/`, `src/graphql/`):
A product's wiki. The served wiki is madarch's own thin app (`wiki/app/`),
served by a local madarch through the `madarch init` and `madarch serve`
commands (`src/product-wiki/`). Every page is a template the app runs over one
GraphQL API derived from the manifest; everything it shows is an entity of the
graph. (Decisions 0018, 0036.)

**Product repository**:
One product's knowledge kept as Markdown and YAML in a git repository of its
own, apart from the product's code; before it has a name it is a draft. Its
files reach the graph through the files plugin, like a code repository's; the
product's kinds and their exclusions decide what is published.

**Draft product**:
A product repository created by `madarch init` outside Git: a folder `idea-YYYY-MM-DD`
under the products home, with a stable id, an empty `docs/`, and its wiki
served from the working tree.

**Madarch home**:
Madarch's own folder on a machine (`~/madarch` by default), moved by
`MADARCH_HOME`: the products home and everything madarch keeps for the person
live under it.

**Products home**:
The folder holding the product repositories (`~/madarch/products` by default),
`products` under the madarch home, moved by `MADARCH_HOME` or `--home`.

**Agents folder**:
`agents/<agent>` under the madarch home (`~/madarch/agents/claude` by default):
where madarch installs the ACP adapter it fetched for an agent, one pinned
version per folder, beside the products and never inside one.

**ACP adapter**:
The program that lets madarch drive a coding agent over the Agent Client
Protocol (decision 0026). Claude Code and Codex need an npm package for it
(`@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`,
pinned in `src/fill/acp-probe.ts`); omp carries ACP in its own program; the
person's sign-in stays the agent's own, and madarch never asks for it.

**Manifest**:
The `workspace.yaml` of a product repository, carrying its `schemaVersion`,
`id` and `name`, the skill set it pins and the code repositories it spans;
how madarch recognises a product and reads its identity.

**Wiki app**:
Madarch's own React app built by Vite from `wiki/app/`, served by the local
madarch server to show a product's wiki.

**Page**:
What a product's wiki shows, from one of two sources: a document page, one
Markdown file under the product's `docs/` or its `README.md`, read from git at
every ask and shown at `/doc?path=<its path within the product>`; or a graph
page, a view of one page-worthy graph node read from the fill's fact store,
never a file in git, shown at `/e/<id>` (decision 0026, "Pages").

**Diagram renderer** (`vendor/archify/`):
The vendored archify renderer that draws the wiki's architecture and relation
diagrams at LikeC4's positions; the app's build bundles it into the wiki's
assets (`scripts/build-wiki-archify.ts`). A template's diagram component draws
in one of three formats: LikeC4 (interactive), Mermaid, or archify (decision
0036, section 7).

**Open question**:
What the fill does not know and a person or an agent must settle: a `question`
fact of the graph, raised by a checked write or by a stage, of one of the
charter's eight types (meaning, contradiction, undocumented behaviour,
assumption check, term, unverifiable, decision rationale, access or document
needed). It is open until an answer names it, and its rank is how many pages an
answer would change.
_Avoid_: issue (the tracker's), comment (the wiki's discussion)

**Answer**:
The record that closes an open question, and — the same fact — what a person
decides about a page's proposed content: an `answer` fact whose `decision` is
`answers`, `accepts` or `rejects`, held by the product rather than by a unit of
a run. A person's answer is `declared` and stands accepted; an agent's is
`inferred`, proposed, and cites the place it read.

**Decision record**:
A person's answer or acceptance as Markdown in the product's git:
`answers/` and `acceptances/`, one file per decided node, dated and signed, with
the person's own Markdown under its heading. The graph reads it back, so the
record is the file and the graph is its reading.
_Avoid_: comment (a discussion message, which is a different record)

**Next step**:
What a page recommends doing next, decided from the graph alone: its own most
depended-on open question first, then a scope nobody covered on a node the fill
ranked important, then an assumption to review, and nothing when nothing waits.

## Tests

**Test layer** (ru: слой тестов):
Where a test file stands in the pyramid — unit, integration or end-to-end — declared by
its folder under `test/` and held by `check:tests` on what the file reaches. Most behaviour
is checked in the cheapest layer that can catch its defect (owner, 2026-11-18: «Основную
часть покрываем дешевыми unit тестами и лишь малую часть интеграционными и еще меньше e2e»).
_Avoid_: test type, test level

**Unit test** (ru: модульный тест):
A test in `test/unit/` whose value imports reach no database, child process, socket or
browser; it runs in milliseconds.
_Avoid_: pure test, fast test (for the file)

**Integration test** (ru: интеграционный тест):
A test in `test/integration/` that runs in one process against real parts the unit layer
cannot hold: a database on the test pass's server, a git fixture, an in-process HTTP server,
the in-process plugin session.

**End-to-end test** (ru: сквозной тест; e2e):
A test in `test/e2e/` that runs madarch as a reader runs it: the binary or CLI as a
process, the api and fill roles, a store folder another process reopens, the real plugin
sandbox, a browser.
_Avoid_: smoke test, system test

**Fast suite** (ru: быстрый набор):
The unit layer plus the integration and end-to-end files a change touches
(`bun run test:fast`): the developer's and reviewer's check, seconds to a few minutes.

**Full suite** (ru: полный набор):
Every functional test of the three layers (`bun run test`): the check of CI and of
acceptance, at most about fifteen minutes of wall time on CI's shape (owner, 2026-11-18).

**Measurement suite** (ru: набор замеров):
The tests in `test/measure/` that hold speed and memory requirements against recorded
baselines, in their own blocking CI job; the only tests that assert elapsed time.
_Avoid_: performance test (inside a functional case), perf flag

**Case bound** (ru: срок случая):
How long one test case may run before it fails, named with `bound()` together with the
measurement it is three times; a case of the unit layer names none.
_Avoid_: timeout (for a requirement)

**Layer budget** (ru: бюджет слоя):
The serial seconds a test layer may take on CI's shape (`test/budget.json`), summed from
the shards' timings; the layers' budgets add up to the full suite's fifteen minutes.

> **Note — open question for the Architect:** The agreed serial layer budgets total
> 21.5 minutes (1.5 + 12 + 8), not the fifteen-minute wall limit. Meeting that wall
> limit requires shards; it is not the sum of the serial budgets. The fast suite
> includes unit plus affected integration/end-to-end files, not one folder. Please
> confirm these interpretations before implementing the budget and fast-suite gates.
> No owner-agreed number is changed by this note.

**Check map** (ru: карта проверок):
The list a test rewrite carries: each old case, the behaviour it checked, and the new
cases and layer that check it now; with the coverage comparison it shows no check was lost.

**Test pass** (ru: прогон тестов):
One `bun test` invocation, with its own scratch home and one PostgreSQL server.
_Avoid_: run (a run is a fill — see Run)

## Open

- The name of the file that lists the repositories composing the graph and
  their pinned refs.
