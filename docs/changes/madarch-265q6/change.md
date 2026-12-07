# A fill fills the required key-edge parent of the kind it was asked for

Change: madarch-265q6
Base: fc77f7195659f0ab1f15b9636ed847334b32292f
Tasks: madarch-265q6
Kind: no-behavior

## Intent

A live agent fill of glossary terms on the owner's stand ran for 239 s and died with `the run failed: no unit
published`. The unit's own journal named why:

    plugin-turns/agent-fill:doc.term raised: REQUIRED_PARENT doc.term.doc.term-subject

`doc.term` declares `derives-from: [domain]` and the required `key-edges` role `doc.term-subject`
(`term.in-domain` → `domain`), and the graph writer refuses every term without that parent (`src/graph/write.ts`). The
plan, however, treated `domain` as an unasked conceptual prerequisite: its agent gaps "wait for a later fill"
(madarch-64o5.63), so the plan ran the term's agent turn with no subject field in the graph and no way to name one.
The agent was also told nothing about the role — neither its task nor `plugins/agent-fill/prompt.md` mentioned
`keyEdges` at all — and when it submitted a term without one, the writer's refusal raised out of the turn instead of
answering the `submit_result` call, so the whole unit died and the run published nothing.

A required key-edge parent is now a prerequisite of the fill's own order: the fill that is asked for a dependant kind
fills the parent too, keeps its turn before the dependant's, and — where nothing can produce the parent — names it
before the run instead of starting a turn that cannot succeed. The agent reads each required parent role in its task,
the prompt shows the `keyEdges` field of a vertex, and the writer's own refusal of a fact answers the tool, so an agent
that states a term without its subject can correct the batch or end the fill with a partial marker.

Two more findings came from the same run's expanded agent journal. A message the agent streamed one chunk at a time was
recorded as a card per token (`I`, `'ll`, `inspect`, …), so a person read a wall of one-word cards instead of the
sentence; consecutive chunks of one message are now one step of the record. And the panel that counts what the agent
read said "Открыто файлов: 0 · Ни один файл не открыт" while the agent read documents through `graph_text`: the count
only knew the file callbacks, and a `graph_text` read is now recorded beside them, by the entity and the field it took.

The plan's own listing is the third place the parent was missing (the Architect's reading of the rule): the kinds a fill
adds were collected from `derives-from` and producers' reads alone, so a parent a kind cannot be written without —
declared only through its required `key-edges` role — reached the plan's selected kinds but was neither named as what the
request needs ("needed for …") nor ordered before its dependant. One list of prerequisites now feeds the plan, the
target list and its order: `derives-from` kinds and required key-edge parents together.

A stand that must run the free gateway model from the browser had no way to name it: `MADARCH_FILL_MODEL` and
`MADARCH_OMP_EXTENSION` were named in the probe's own words but read nowhere, so a rebuild that set them would have
changed nothing. They now reach `omp`'s launch: `MADARCH_FILL_MODEL` as `--model`, `MADARCH_OMP_EXTENSION` as
`--extension`, and the child keeps the machine's environment, so the provider keys under its own home still stand. An
adapter that takes no such setting is untouched, and the probe reports the arguments it started with.

No requirement changes: the fill still fills exactly the kinds it was asked for and the kinds their facts rest on, and
the plan still names what it leaves out; the exchange still keeps what the agent was given, streamed, read and returned,
within the same bounds.

## Out of scope

- The other three findings of the same live run (ALX-3113, ALX-3122, ALX-3123) and the stand itself, which is untouched
  until the whole package of fixes is ready.
- A live model run of the fill on the free gateway model. The plan, the tool contract and one end-to-end press on
  `doc.term` with `domain` are proven below; the free model's own run is cut by the turn's idle-call bound and waits for
  the decision that bound belongs to.
- Conceptual `derives-from` prerequisites that are not key-edge parents: their agent gaps still wait for the fill that
  asks for them (madarch-64o5.63).

## Rationale

Two rules meet here and only one of them can give way. An unasked conceptual prerequisite keeps its agent gaps for a
later fill so that pressing a fill for one kind does not quietly spend the agent on the whole catalogue. A required
key-edge parent cannot be left out at all: the writer refuses every fact of the dependant kind without it, so deferring
it does not make the fill smaller, it makes it fail. The planner therefore joins the parent to the fill, which is the
same rule it already applies to a read that needs a real source now. Deferring the parent stays for every kind the
writer does not require.

## Preserved contracts

- fill-orchestrator/plan: a run still plans its units from the declared stages and the product's configuration; the plugin-turn stage plans one unit per kind it will fill, and a kind it cannot fill is named, never started.
- fill-orchestrator/attempt: a unit still follows one attempt through a lease, a draft and a validation; a fact the graph's writer refuses is answered to the agent as the tool's own refusal, and the attempt's own failure is the writer's, not a hidden one.
- product-repository/manifest: a product's manifest still declares its kinds, their keys and their required `key-edges` roles, and the reader refuses what the contract refuses; the fill reads those declarations as written.
- product-wiki/acp-agent: madarch still drives the agent over the Agent Client Protocol, the agent's facts still come through `submit_result` alone, and the chat text is still no channel for them.
- product-wiki/logs: an agent's exchange is still recorded with the run — what it was given, every step it streamed, the files and entity text it read, its answer, its tokens and its time — inside the record's own bounds, and a cut is still said.

## Coverage

- fill-orchestrator/plan: test
- fill-orchestrator/attempt: test
- product-repository/manifest: test
- product-wiki/acp-agent: test
- product-wiki/logs: test

## Blocking questions

None.

## Design and decisions

The planner treats a required key-edge parent as a prerequisite beside `derives-from`: `fillKindsOf` reports the parent
kinds of a kind's `key-edges` roles, the plan's prerequisite walk follows them, and the agent's wildcard covers them for
the kinds the fill was asked for and their prerequisite closure. A kind's agent task and the fill prompt state each
required role, so the agent knows the parent before it writes. The graph writer's refusal of a fact is read by its own
code word (`REQUIRED_PARENT`, `MISSING_ENDPOINT`, `UID_IDENTITY_CONFLICT`, …) and answered as the tool's refusal.

A parent is required because the dependant's vertex cannot be written without it, so only a kind this run states facts
of carries its roles into the fill: the walk follows the required parents of the kinds asked for and of the parents they
bring, never the conceptual `derives-from` chain. A kind that joins the fill only as an ancestor the run writes nothing
of keeps its roles for the fill that writes it, so asking for a code module does not spend an agent turn on the container
its component derives from (the graph MCP fixture's red `partition-bootstrap`, ALX-3124).

## Acceptance evidence

A real product, no mocks, walked on 7 December 2026.

The engine fix was walked end to end on a product made by `madarch init --template everything` over a two-commit
repository whose only document, `docs/GLOSSARY.md`, names one business area and two terms, with the `glossary` producer
removed so the agent — not a plugin — fills the terms:

- The plan named the parent by itself and ordered it first: `Also filling domain, needed by doc.term.` and
  `Filling in dependency order: system.product, code.blob, product-profile, code.repository, code.directory, code.file,
  domain, doc.term.` The graph held no `domain` before the press.
- `agent-fill:domain` ran first (codex, 68 s) and wrote the one area the document names. `agent-fill:doc.term` then ran (codex, 76 s):
  its `Task:` carried the role (`{"role":"doc.term-subject","edge":"term.in-domain","side":"from",
  "parentKinds":["domain"]}`), the run validated 2 vertices and 4 edges with 0 entries left out, and the fill applied
  two `term.in-domain` edges from the terms to that area. The graph holds the terms `order` and `refund`, each with its
  definition and its evidence at the document's own lines. No `REQUIRED_PARENT` refusal occurred, and the run ended
  `succeeded` rather than `no unit published`.
- Two facts from the same walk belong to neighbouring work, not to this change: a kind once marked `inapplicable` by a
  producer that a later product no longer runs is skipped by every later fill (`src/fill/plugin-turns.ts`, madarch-eh8wm),
  which is why the product was made fresh for this walk; and a free gateway model (`GigaChat 4` through `omp`) was cut
  twice by the turn's idle-call bound — 24 tool calls without a committed batch, call 25 of the turn — while it reached
  the graph through one code cell per query and never submitted a batch. The bound is the owner's decision of 2026-11-30
  and no setting switches it off, so the free model's press waits for that decision.

### The turn a free model is given

The same walk named a defect of the launch rather than of the bound. Left to its own defaults `omp` hands the model an
`eval` tool whose JavaScript and Python cells run MCP calls from code, and a `bash` tool: the free model spent its whole
first turn inside `eval` cells — 14 blind repeats of one graph query, then `ls` and `cat` behind permission refusals —
and was cut at 24 calls before it stated a fact, having read the graph through code the prompt never describes.

`omp` is now started in an ACP turn with an overlay madarch writes itself, `<madarch home>/agents/omp/acp-config.yml`
(`eval.js: false`, `eval.py: false`, `bash.enabled: false`), named by `--config` beside `--no-skills --no-rules
--no-lsp`; the adapter's own files are written before every launch (`launchFiles`, `acpLaunchOf`), so a stand and a
laptop read the same overlay. Nothing the loop breaker counts changed: the same 24 calls still cut a turn that commits no
batch.

The overlay outlives the launch that wrote it, and more than one turn can read it at once (review ALX-3130): the
preparation therefore leaves a file whose bytes already stand untouched and replaces one that must change through a
temporary file renamed into place, so a turn already running never opens an empty overlay and never falls back to the
defaults this change exists to remove. Asking whether a launch works prepares nothing (`acpLaunchArgsOf`), so the page of
offers and the probe's own check leave the disk as they found it, and the probe prepares an adapter's files once, after
the adapter was found, reporting an agent whose launch cannot be prepared without silencing the agents beside it.

With that launch the gateway model reaches the graph through the tools the prompt names:

- `GigaChat 4` made 24 direct `mcp__madarch_graph_*` calls — schema cards, entity and document queries, four text reads —
  and never called `submit_result`: the turn ended at the idle-call bound, so the fill failed at the area it needs before
  the terms. Its own model quality, not the launch, is what is left there; the gateway on this machine offers no other
  free model (`omp models` lists seven, `Qwen4-35B-A3B` is no longer among them).
- `glm-5.3-flash` — the same gateway, the same launch, the same product — filled the walk green: the area turn made 20
  direct MCP calls and wrote the area, the term turn made 18 and published both terms with their required edges, and the
  run ended `succeeded`. The journal says exactly what that turn cost: it offered 10 entries, the graph took 6 of them —
  2 vertices and 4 edges (each term's `term.in-domain` and its `domain.uses-term` reverse) — and left 4 out, the same
  edges sent a second time, which the host refuses because the graph already holds them (`fill-20261207T160322562Z`,
  `leftOut: 4 of 10 entries`; the turn's own closing text says it re-sent its batch, and its end marker was recorded as
  `partial` for that reason). The four refusals cost nothing the document holds: both terms stand with their evidence and
  their required parents.

## Where it is seen

Kind: request
Place: `POST /api/fill-plan`, and the fill page's run preparation that reads it

1. A person opens a product's fill page, checks the glossary-term kind, chooses an agent and a token cap, and asks for the
   plan: the preparation now names the term's subject field among the kinds this press fills and shows its turn before
   the terms' turn, instead of planning terms alone.
3. The preparation names the added kind beside the one they checked ("needed for …") and lists its turn among the units
   the press will run, so the extra cost is on the page before the press, not hidden behind the chosen kind.
4. The person presses the same fill on the stand at `192.168.0.25:7823`, where the unit carries `MADARCH_FILL_MODEL` and
   `MADARCH_OMP_EXTENSION`: the free gateway model runs straight from the browser, with no wizard step.
5. The person opens the run's agent journal after the fill: `Task:` carries the term's required parent role, the agent's
   message is one block of text rather than a card per word, and the reads block lists the documents it read through the
   graph instead of saying that no file was opened.
2. The person presses the fill: the subject fields are written first, and every term the agent states names one, so the
   run publishes terms instead of failing with `no unit published`.
3. A product whose plugins cannot fill the subject field at all names that kind in the preparation before the press,
   rather than starting a run that cannot succeed.
