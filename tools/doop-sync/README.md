# Doop Sync (`tools/doop-sync`)

Deterministic, offline CLI (no network calls, no secrets, 0 LLM tokens) for checking drift and syncing design tokens between a Doop snapshot JSON (`canvasId: "2Mw4H2grE_"`) and `madarch` (`plugins/ui/theme-default/src/styles/tokens.css`, `design/doop-manifest.json`, `plugins/ui/*`).

## Why Snapshot-Based?

Doop webhooks do **not** emit `frame.updated`, `component.updated`, or `tokens.updated` events (only `comment.*`, `frame.created`, and `task.*`). Because of this limitation, synchronization runs from an exported JSON snapshot (obtained via polling or MCP/API export outside this tool) rather than webhook push events.

## Two Directions

1. **Doop → code (this step):** export a snapshot JSON from Doop canvas `2Mw4H2grE_`, run `drift` in CI/acceptance or `sync-tokens --write` locally, and open a **Draft PR** for review. Never auto-merge into the main branch.
2. **Code → Doop (future step):** add Storybook stories for `plugins/ui/*` and push component metadata back via `sync_storybook`, updating `doopComponentId`, `approvedRevision`, and `status` in `design/doop-manifest.json`.

## Snapshot JSON Schema

```json
{
  "canvasId": "2Mw4H2grE_",
  "revision": "rev-1",
  "tokens": [
    { "name": "--text", "light": "#181614", "dark": "#f5f2ec" },
    { "name": "--border", "light": "#19171417", "dark": "#fffcf514" }
  ],
  "components": [
    {
      "id": "cmp_1",
      "name": "Button",
      "sourcePath": "plugins/ui/button",
      "description": "Primary action button",
      "revision": "rev-1"
    }
  ]
}
```

- `canvasId` is required and must match the manifest canvas (`drift` checks `--manifest`; `sync-tokens` checks `design/doop-manifest.json`).
- `tokens` is required in both `drift` and `sync-tokens`; each token must define at least one of `light`, `dark`, or `value`. Leading `--` is optional and normalized automatically.
- `components` is required in `drift` and optional in `sync-tokens`.

## Commands

CLI argument parsing uses `node:util.parseArgs` in strict mode with per-subcommand option lists (`drift` rejects `--write`/`--dry-run`; `sync-tokens` rejects `--manifest`/`--plugins-dir`).

```bash
# Check token and component drift (exit 0 = clean, exit 1 = drift)
bun tools/doop-sync/run.ts drift \
  --snapshot snapshot.json \
  [--tokens plugins/ui/theme-default/src/styles/tokens.css] \
  [--manifest design/doop-manifest.json] \
  [--plugins-dir plugins/ui] \
  [--json]

# Preview literal token updates (default: --dry-run, no files modified)
bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json

# Apply literal light/dark updates while preserving comments, formatting, var(--...) aliases, and code_only tokens
bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json --write
```

## Semantics

- **CSS scanning:** tracks nested `:root`, `:root[data-theme="light"]`, `@media (prefers-color-scheme: dark)`, and `[data-theme="dark"]` / `[data-doop-theme="dark"]` blocks, skipping comments/strings and tracking parenthesis/bracket depth (so unquoted `;` inside `url(data:image/png;base64,...)` stays inside the value). Leading and trailing comments around declaration values are preserved on `--write`. Unclosed quotes, comments, braces, or parentheses fail closed. Because root `package.json`, `bun.lock`, and `gates/limits.json` are fixed in this PR (and importing transitive `postcss` is disallowed), CSS scanning stays within a minimal scoped scanner rather than a third-party dependency; adopting `postcss` requires a follow-up change covering those files.
- **Separate theme contexts:** light checks `:root` and (when it defines custom properties) `:root[data-theme="light"]`; dark evaluates `@media (prefers-color-scheme: dark)` and `[data-theme="dark"]` independently, each inheriting only from `:root`, and flags `dark_block_mismatch` when effective dark values disagree.
- **Colors & aliases:** normalizes `#RGB`/`#RGBA`/`#RRGGBB`/`#RRGGBBAA` and `rgb()`/`rgba()` (8-bit alpha rounding, so `#19171417` equals `rgba(25, 23, 20, 0.09)` and `#fffcf514` equals `rgba(255, 252, 245, 0.08)`), and resolves `var(--...)` aliases recursively with cycle protection.
- **Safe writes:** `sync-tokens` validates the entire plan before writing (rejects malformed syntax, control chars/newlines, unbalanced delimiters, top-level `;`/`{`/`}`, non-color values for color tokens, and unresolved aliases), re-parses the resulting CSS to confirm declaration structure is unchanged, and refuses to write on errors. If a token exists only in `:root` with a different value from Doop's `dark` value, `sync-tokens` reports `missing_dark_override` and exits `1` instead of silently succeeding.
- **`code_only` tokens:** CSS tokens absent from the Doop snapshot are listed under `codeOnly` and are **not** treated as drift or deletion errors.
- **Component classes:** `synced` (unique manifest binding with `sourcePath === "plugins/ui/<plugin>"` and existing directory), `draft` (marked in manifest), `legacy_v1` (path `src/components/` or description containing `Storybook:`), and `unlinked` (no valid manifest link). Unlinked `plugins/ui/*` directories, duplicate `doopComponentId`/`plugin` entries, `sourcePath` mismatches, `synced` entries missing `doopComponentId`, missing snapshot entries, missing pinned revisions, and revision mismatches are reported as drift.
