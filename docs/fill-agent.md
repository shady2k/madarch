# Agent gap fill

Agent gap fill runs through the shared AI platform (`@madarch/contract-ai`, `plugins/platform/ai`, `plugins/storage/ai`, and an installed driver such as `plugins/ai/openai-compatible`).

By default, `fill.plan` and `fill.run` without an explicit `producers` list select only `deterministic` producers. To run the agent gap filler, pass `producers: ["agent"]` explicitly, grant the `ai.use` permission, configure driver profiles via `MADARCH_AI_PROFILES`, and enable an active workspace AI policy via `MADARCH_AI_POLICIES` (authoritatively synced into `ai.store` on startup for both in-memory and PostgreSQL storage; removing a workspace from `MADARCH_AI_POLICIES` disables AI for that workspace). Without an active workspace profile, AI stays disabled with zero provider calls and zero fallback between drivers.

The `plugins/fill/agent` extractor has no direct AI token and no `operations.invoke` access. It prepares the task instructions (always in English, with authored prose directed to the workspace `contentLanguage` while keeping direct quotes, source code, file paths, and identifiers verbatim) and validates model proposals and deterministic citations. The trusted `plugins/platform/fill` orchestrator opens the `aiFor("fill.agent")` session, executes scoped graph read tool calls (`graph.schema`, `graph.search`, `graph.show`, `graph.text`), verifies citations, and writes accepted intents under a single shared cancellation/deadline signal.

Token usage is accounted by `plugins/platform/ai` and `plugins/storage/ai` via atomic pre-dispatch reservations and post-turn settlement (including errors and cancellations), never trusted from the model JSON payload. If provider usage is `unknown`, the reservation is held and further turns stop immediately.

Default budgets and batch limits:

- `maxTurns`: default `24` (hard ceiling `24`).
- `maxTokens`: default `24000` (hard ceiling `24000`).
- `timeoutMs`: default `120000` (hard ceiling `120000`).
- Proposals per turn: max `32`.
- Total accepted proposals per run: max `128`.
- Lines per citation: max `100` inclusive (`lineEnd - lineStart < 100`).

## OpenAI-compatible budget assurance

No production profile currently has a verified input + output ceiling. A profile declared in `MADARCH_AI_PROFILES` cannot certify its own budget or supply SDK default headers. Until a profile is verified in trusted application code, its first turn returns `unsupported_budget` with no HTTP request.

A trusted entry binds a profile ID, exact endpoint, and model to a documented input upper bound (including the gateway's template/prefix, history and tool serialization) and confirmed enforcement of `max_completion_tokens`. An arbitrary OpenAI-compatible API does not promise either property. The byte-based estimate is applicable only to a server separately verified to satisfy that bound; the test-only entries are for local mocks with controlled requests and scripted responses, not evidence about a public provider. Never add a production entry without evidence for that exact deployment.
