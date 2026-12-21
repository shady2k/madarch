# Agent gap fill

Agent gap fill runs through the shared AI platform (`@madarch/contract-ai`, `plugins/platform/ai`, `plugins/storage/ai`, and an installed driver such as `plugins/ai/openai-compatible`).

By default, `fill.plan` and `fill.run` without an explicit `producers` list select only `deterministic` producers. To run the agent gap filler, pass `producers: ["agent"]` explicitly, grant the `ai.use` permission, configure driver profiles via `MADARCH_AI_PROFILES`, and enable an active workspace AI policy via `MADARCH_AI_POLICIES` (authoritatively synced into `ai.store` on startup for both in-memory and PostgreSQL storage; removing a workspace from `MADARCH_AI_POLICIES` disables AI for that workspace). Without an active workspace profile, AI stays disabled with zero provider calls and zero fallback between drivers.

The `plugins/fill/agent` extractor has no direct AI token and no `operations.invoke` access. It prepares the task instructions (always in English, with authored prose directed to the workspace `contentLanguage` while keeping direct quotes, source code, file paths, and identifiers verbatim) and validates model proposals and deterministic citations. The trusted `plugins/platform/fill` orchestrator opens the `aiFor("fill.agent")` session, executes scoped graph read tool calls (`graph.schema`, `graph.search`, `graph.show`, `graph.text`), verifies citations, and writes accepted intents under a single shared cancellation/deadline signal.

Token usage is accounted by `plugins/platform/ai` and `plugins/storage/ai` via atomic pre-dispatch reservations and post-turn settlement (including errors and cancellations), never trusted from the model JSON payload. If provider usage is `unknown`, the reservation is held and further turns stop immediately.

Default budgets and batch limits:

- `maxTurns`: default `24` (hard ceiling `24`).
- `maxTokens`: default `24000` (maximum reservation budget, based on reported usage).
- `timeoutMs`: default `120000` (hard ceiling `120000`).
- Proposals per turn: max `32`.
- Total accepted proposals per run: max `128`.
- Lines per citation: max `100` inclusive (`lineEnd - lineStart < 100`).

## OpenAI-compatible profiles and token budget

A profile can reference a host API key through `apiKeyRef`. The value names an environment variable. Use `allowNoKey` for endpoints that require no key.

The driver sends the remaining budget as `max_completion_tokens`, a limit on the requested completion length. Prompt tokens, including conversation history and tool definitions, count toward the reported total. An already dispatched turn can exceed the remaining budget. The runtime settles its full reported cost and processes a valid response. If the response requests another turn, the runtime stops with a token budget message. Agent fill retains proposals that passed validation.
