# Agent gap fill

Set `MADARCH_FILL_AGENT_RUNNER` to the absolute path of a trusted executable. The app then includes the agent producer in `fill.plan` and runs it after the deterministic producers in `fill.run`. Select producers explicitly with the existing `fill.run` input if you want a subset.

The executable receives one JSON turn on stdin and returns one JSON result on stdout. The TypeScript `AgentRunner` type describes the payload. For example, this result requests a scoped graph read.

```json
{ "tokens": 140, "read": { "name": "graph.search", "input": { "query": "deployment", "limit": 5 } } }
```

The next turn receives the result as `observation`. A runner can return an evidenced proposal batch with `status` set to `continue`, `complete`, or `partial`. Each citation refers to a deterministic node whose `content` or `code` text is visible through `graph.text` and uses the 1-based lines displayed by that operation. The plugin maps them to source lines before writing evidence. Synthetic nodes created by previous agent runs cannot be cited.

Default budgets and batch limits:

- `maxTurns`: default `24`.
- `maxTokens`: default `24000`.
- `timeoutMs`: default `120000`.
- Proposals per turn: max `32`.
- Total accepted proposals per run: max `128`. Exceeding `32` proposals in a turn or `128` total stops the run as `partial` while keeping previously accepted intents.
- Lines per citation: max `100` inclusive (`lineEnd - lineStart < 100`).

Invalid turn envelopes are rejected explicitly with a diagnostic problem (`status` must be `continue`, `complete`, or `partial`, and `read` must be mutually exclusive with `proposals`/`status`). Individual invalid proposals are rejected without discarding valid proposals from the same turn or earlier turns. Argument validation errors on allowed `graph.*` reads are recorded as problems and returned in `observation` as `{ "error": "..." }` without discarding previously accepted intents.

Use `remainingTokens` as the provider budget and report actual usage for the turn, including input tokens. The executable is a trusted adapter and should enforce the provider budget before starting a request. The app caps the number of calls, reported token usage, and wall-clock time and kills the runner process on cancellation. Preserve any provider session state inside the adapter if the model needs more context than the current observation.
