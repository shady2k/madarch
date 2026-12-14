# 0047. Fill agents read pinned paths and submit facts in a file

Status: accepted
Date: 2026-12-12
Work: ALX-3868, ALX-3870, ALX-3871; evaluation: ALX-3700
Supersedes in part: [0026](0026-graph-first-fill.md) and [0046](0046-operation-registry.md).

## Context and decision drivers

The owner approved this fill contract on 2026-12-12 at 22:17 MSK (ALX-3693). In the control evaluation after PR #645, none of six live runs completed both `domain` and `doc.term`. Four of 219 scoped calls failed with `CURSOR_STALE`. The deterministic client completed both units in the same sandbox. The agent was spending calls on discovering schemas, finding files through graph searches, continuing lists and negotiating writes. This is a real fill problem, not a reason to replace the registry or change the Graph. Token accounting and reference scoring are separate work (ALX-3869).

The agent needs enough context to pick what to read, stable evidence tied to the fill's commit, and a way to retain useful work after interruption. The engine still owns scheduling, catalogue constraints, evidence validation, publication and coverage. This preserves the self-filling charter's local orchestration, limited runs and publication at stage boundaries.

## Considered options

- Keep operation discovery, graph pagination, individual writes and explicit finish. Reuses the existing client flow but leaves the agent to negotiate several contracts before it can do the task.
- Mount a virtual repository with FUSE or materialize a clone per attempt. Familiar file tools, but an extra runtime/storage boundary and more setup. Neither is needed for path-based reads.
- Preselect source paths in the catalogue or run a one-shot prompt over a fixed source packet. Cheap for an annotated evaluation case, but selection would no longer be the agent's job and a new repository could omit the evidence before the agent sees it. The one-shot run is an evaluation reference only.
- Use the existing sandbox and registry for task-oriented reads, with one attempt-local output file collected by the engine. Chosen: fewer round trips and deterministic line continuation without weakening pinning or introducing another graph writer.

## Decision

### Start with the Graph, not a file packet

Start the ACP session under the existing native sandbox (`bwrap` on Linux, `sandbox-exec` on macOS). Keep Bash and the agent's existing built-in tool set; the operating-system policy, not a tool toggle, is the security boundary. The agent does not get the host's working tree or Git object store. The attempt-scoped registry projection keeps its existing authenticated loopback and server-owned product, pin and scope. Ordinary extraction plugins keep their distinct stdio projection and `network: none`.

The first prompt has a compact, deterministic, scope-filtered Graph summary: languages, file counts by type, top-level folders, entity counts by kind, and populated dependencies of this unit selected by the catalogue's `relation-constraints`. Keep these summary sections fixed; add no manifest selector unless live evaluation shows that the summary adds noise. Take the task and field declarations from the catalogue; supply a short example of a result line and roughly ten lines of command help. Do not copy file contents, rank or preselect source files, add source-path selectors to the catalogue, or require `describe` or schema requests to start work. Give a scope-relative path convention, including how to disambiguate multiple authorized repositories, without exposing internal UUIDs.

The entity kind manifest may declare its own `binding.agent`, alongside the existing per-field `binding.agent`. The kind-level value is optional free text from the product owner describing what to look for and how to recognize an instance of that kind. The Plugin SDK carries it into the first prompt for the unit's kind, alongside any field-level guidance. If absent, add no kind-level guidance or placeholder. Treat it only as semantic guidance: no file paths or masks as selectors, no change to read authorization or scope, and no source selection by the engine. This amendment was approved by the owner at 22:21 MSK on 2026-12-12 and will be implemented in ALX-3871.

### Read by path through the same operation registry

| CLI | Result |
| --- | --- |
| `madarch ls [path] [--type <type>]` | Authorized paths under a directory; collapse deep subtrees into entries the agent can expand by path. |
| `madarch cat path[:from-to] ...` | One or more authorized files, with inclusive, one-based line ranges; headers and line numbers identify each file and its continuation. |
| `madarch grep text [path]` | Literal text search, grouped by file with small context and `path:line:text` matches. |
| `madarch show <kind>` | Compact scoped Graph context for a declared kind, not a schema dump. |

Declare these operations once, with Commander positional arguments and flags, Zod contracts and the same Hono dispatcher. Give each command useful `--help` and an example. Keep results and ordinary listing/context headers on stdout; diagnostics and a compact resume hint for truncated output go to stderr. Do not wrap the default result in JSON metadata or require JSON on stdin for reads. A refusal identifies the offending argument and the command or `--help` invocation to recover.

Resolve a path only in the attempt's authorized repository and commit. Resolve it to the internal file identity and blob; do not let input choose the commit or Git revision expression. Use the existing trusted Git snapshot/blob boundary ([0037](0037-file-text-from-git-by-blob-id.md)): batch blob reads via `git cat-file --batch-command` and literal `git grep -n` against the pinned tree with the authorized path scope, not the working tree, an independently mounted checkout or the published text index. The same boundary supplies raw evidence bytes to the importer. Return neither content nor path metadata outside the grant. Do not interpret external paths, symlinks or submodule contents as reads from the pinned tree.

Bound a command's output once at about 50 KB and 2,000–3,000 lines (whichever comes first), counting headers and context. For source output, name the file and next unread source line and give a usable resume command; `grep` can continue a particular file by source line or narrow the path (`--help` documents the form). An oversized line must not cause an endless retry at that line: identify any skipped or shortened line and advance. Directory output resumes by narrowing a subtree. No opaque cursor or live Graph revision on this path. The current generic `READ_BYTES = 8_192` is a byte cap, not ADR 0026's historical 8K-token figure; do not layer that generic cap onto the new agent commands. Ensure the harness does not apply a lower second cap that silently loses the result or resume hint.

### Submit a file; settle once in the engine

The agent appends one JSON fact per line to `out/facts.jsonl` in the attempt's private writable area. The file is a handoff, not a store or an authority grant. Each line has the catalogue's fact shape and an evidence locator (authorized repository-relative path, inclusive line range and quote); the runner derives the commit, blob and internal IDs. After the ACP turn ends or is interrupted, stop writers and collect the file once for that attempt, including complete lines already on disk. Accept only a bounded regular file from the attempt output area; do not follow symlinks or read arbitrary host paths. Do not import a previous attempt's file. The attempt still must own its generation when results are settled.

Parse one line at a time; validate each fact against its catalogue schema, reference/relationship constraints and the attempt's authority, and compare the quote with the indicated raw blob lines. An invalid or torn line produces one actionable diagnostic with its output-file line number and does not discard other valid lines. Evidence integrity is distinct from whether the cited passage semantically supports the claim; evaluation checks the latter. Submit accepted facts through the existing unit publication path and single Graph writer, preserving generation fencing, provenance and publication barriers. A partial import is not authorization to retract unseen or unprocessed facts or to mark their scope covered.

Use ACP `stopReason` and the optional `complete`, `partial` or `none` marker in the final answer (if supplied, the marker is the entire trimmed answer). A normal `end_turn` with no marker needs no additional round trip: a validated result with no known incompleteness can settle as complete. A cancellation, bound or lost session settles as partial and preserves valid lines regardless of the marker. An explicit `partial`, rejected lines, or a missing usable result without an explicit `none` is also incomplete. A clean `none` with no submitted facts means no findings; it is neither proof of exhaustive coverage nor permission to retract. A contradictory `none` is incomplete, and does not discard valid facts. A host-side collection or publication failure is reported as such, not as a successful model turn. Coverage is recorded by the engine, not trusted from the marker.

### Retire the replaced path

At cutover remove attempt-audience `describe`, `graph schema` and the old graph read projections replaced by `ls/cat/grep/show`, plus the live fact submission endpoints and `madarch fill unit finish` (`finish_fill`), their prompt examples and agent-facing handler/dispatch paths. Stage a new projection without exposing a competing supported path if the slices land separately. Do not keep aliases or `410` stubs. The product's `describe`, graph tools, cursors, OpenAPI, operator `fill finish-partial`, and the extraction-plugin stdio contract are not the old fill-agent surface and remain. This decision changes no database schema, GraphQL wiki composition, trust policy or public operator contract.

## Constraints and checks

| Constraint | Acceptance check |
| --- | --- |
| One registry and pin boundary; no old attempt surface | Extend the existing deterministic structural gate over assembled Commander/Hono projections and audience permissions. A fixture that restores the old attempt audience, `finish` or live fact write fails. Product and plugin projections remain tested. |
| Bounded, stable and authorized path reads | In the compiled CLI and real native sandbox, walk `ls` → multi-file `cat` / `grep` → `show`; use a fixture with deep trees, more than 3,000 lines and more than 50 KB, a very long line, two commits and a dirty worktree. Resume with no skipped complete lines or duplicates, including during concurrent Graph updates. Prove ungranted paths do not appear and machine-readable output is not polluted by diagnostics. |
| Catalogue-driven prompt and independent row checks | Through the existing deterministic ACP control (`agent-ux`, `agent-fill-cli`), use two dependent units, one with kind-level `binding.agent` and one without, and a catalogue-defined field with its own guidance. Assert that the SDK carries the optional text into the first prompt only for its kind, preserves field guidance, and omits the kind hint entirely when absent. Assert the same summary sections, dependency context and example without source preselection or a discovery prerequisite. Mix valid, malformed, out-of-scope and wrong-quote lines. Check normal completion, `none`, and an interrupt after a valid line with a torn tail; check the published facts and partial coverage, fenced generations, isolated output and no direct write or finish call. Keep `agent-meter` checks for a bounded stop and the separate fresh-token accounting change. |

Run the gates without a model, in the project box. Trace startup, read, collection, validation and publication separately with the existing attempt identity and accepted/rejected counts; a zero-result run must distinguish system refusal from a model finding nothing. Live evaluation is then started only by the owner: six fresh runs on the training repository (three per incident model), `domain` → `doc.term`, with both valid evidence and a completed pair. Report per run the fully valid result, precision/recall or fact coverage against the reference, turns (target roughly fewer than ten), shell calls, initial input, fresh and cached input, elapsed time and any system failure by phase. Compare with the one-shot reference on the known 11 KB of evidence; it is not a supported product mode. Do not infer model quality from a harness failure.

## Provider audit for ALX-3700 (source only, no requests)

- **DeepSeek:** use `shady2k-gateway/deepseek-v4.1-flash`; record the actual thinking setting in the next run. Madarch supplies the configured model and extension to `omp acp` (`src/fill/acp-probe.ts:169–183`); it does not serialize provider history or force thinking. The installed gateway extension enables `replayReasoningContent`, `requiresReasoningContentForAllAssistantTurns` and `requiresReasoningContentForToolCalls` (`model-capabilities.js:40–69,119`), preserves them on registration (`provider-config.js:10–24`), and hands model and context to the host OpenAI-completions stream (`index.js:10–25,36–52`). In the installed OMP 19.4.9 source, `packages/ai/src/providers/openai-completions.ts:1724–1762` captures streamed reasoning; lines 3038–3151 put it back in earlier same-model assistant messages, including tool-call turns. When no reasoning reached OMP, the DeepSeek profile emits an empty string rather than inventing reasoning. **Yes, the adapter replays captured `reasoning_content` in thinking mode.** This is not proof that every upstream route returns or preserves reasoning; diagnose any future continuation refusal with a sanitized outbound request shape and selected route, not with a new ACP bridge.
- **GigaChat:** use `shady2k-gateway/GigaChat/GigaChat-4-708B-A41` (gateway wire model ID `GigaChat/GigaChat-4-708B-A41`), the exact selector in the prior ALX-3700 series. Use the gateway's non-thinking OpenAI-completions profile: `reasoning: false`, no reasoning effort or reasoning parameters, maximum output 8,192 tokens (`model-capabilities.js:133–144`). This is the exposed client mode, not a claim about the provider's internal inference. Do not add a thinking override or select by a shortened name.

## Consequences

Agents see a shorter task and can replay reads by immutable path and line. Useful work survives a normal interruption without a last tool call. Facts are not visible while the file is still being written, and the engine needs bounded file collection and diagnostics. The sandbox, catalogue, one Graph writer and publication barriers stay authoritative. If necessary, roll back the cutover as a release, not by enabling two attempt protocols on one binary.

## Amendment: fill credentials are exclusive to the attempt

The installation HTTP entry refuses a `MADARCH_RUN_TOKEN` as an attempt
credential before routing a data request. The attempt entry accepts only the
token issued for its live attempt, so a person’s or client’s Bearer token
cannot authorize that entry. For CLI data commands, the installation
credential comes from `MADARCH_TOKEN`, `--token-file` or the saved profile in
that order. The CLI sends an attempt token only to its pinned loopback
listener and follows no redirects for either kind of Bearer credential.
