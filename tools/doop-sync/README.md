# Doop Sync (`tools/doop-sync`)

Deterministic CLI (0 LLM tokens) for checking drift and syncing design tokens between a Doop canvas (`canvasId: "2Mw4H2grE_"`) and `madarch` (`plugins/ui/theme-default/src/styles/tokens.css`, `design/doop-manifest.json`, `plugins/ui/*`). Supports both offline `--snapshot` JSON mode (for deterministic tests and CI) and live read-only Doop API/CLI metadata input.

## Why No Component-Update Webhooks

Doop webhooks do **not** emit `frame.updated`, `component.updated`, or `tokens.updated` (only `comment.*`, `frame.created`, and `task.*`). Synchronization therefore pulls tokens from Doop's HTTP endpoint (`/api/canvases/<id>/tokens?format=css`), parses declarative metadata from `doop pull --ready --expand` output, or reads an exported snapshot JSON.

## Two Directions

1. **Doop → code (this tool):** inspect tokens and per-component revisions from live Doop or a snapshot JSON, run `drift` in CI/acceptance or `sync-tokens --write` locally, and open a **Draft PR** for review. Never auto-merge into the main branch.
2. **Code → Doop (dry-run preparation):** run `sync-storybook` (alias `sync_storybook`) to inspect `plugins/ui/*` metadata, existing `*.stories.{ts,tsx,mdx}` files, and planned actions (`skip_non_component`, `needs_stories`, `ready_to_link`, `ready_to_sync`, `revision_changed`, `in_sync`). Never writes to a live Doop canvas (`mode: "dry-run"`, `writeAllowed: false`); live write requires separate owner/Designer confirmation.

## Snapshot JSON Schema

```json
{
  "canvasId": "2Mw4H2grE_",
  "revision": "snapshot-2026-12-21T20:35Z",
  "tokens": [
    { "name": "--text", "light": "#181614", "dark": "#f5f2ec" },
    { "name": "--border", "light": "#19171417", "dark": "#fffcf514" }
  ],
  "components": [
    {
      "id": "cjhi7ga605",
      "name": "TypeCatalog",
      "sourcePath": null,
      "description": "Type catalog",
      "revision": 8
    }
  ]
}
```

- `canvasId` is required and must match `/^[A-Za-z0-9_-]{1,128}$/` and the manifest canvas (`drift` checks `--manifest`; `sync-tokens` checks `design/doop-manifest.json`).
- `tokens` is required in both `drift` and `sync-tokens`; each token must define at least one of `light`, `dark`, or `value`. Leading `--` is optional and normalized to `--<name>` matching `/^--[a-zA-Z0-9_-]+$/`.
- `components` is required in `drift` and optional in `sync-tokens`. Each component carries its own `revision` (non-negative safe integer or non-empty control-char-free string up to 128 chars), NOT the export timestamp.

## Commands

CLI argument parsing uses `node:util.parseArgs` in strict mode with per-subcommand option lists (`drift` rejects `--write`/`--dry-run`; `sync-tokens` rejects `--manifest`/`--plugins-dir`/`--pull`; `--snapshot` and `--url` are mutually exclusive).

```bash
# Offline drift check (exit 0 = clean, exit 1 = drift or revision warning)
bun tools/doop-sync/run.ts drift \
  --snapshot snapshot.json \
  [--tokens plugins/ui/theme-default/src/styles/tokens.css] \
  [--manifest design/doop-manifest.json] \
  [--plugins-dir plugins/ui] \
  [--json]

# Live drift check via HTTP tokens API + optional declarative `doop pull --ready --expand` output
bun tools/doop-sync/run.ts drift \
  --url https://doop.design \
  --canvas 2Mw4H2grE_ \
  [--pull ./designs] \
  [--timeout-ms 10000] \
  [--tokens plugins/ui/theme-default/src/styles/tokens.css] \
  [--manifest design/doop-manifest.json] \
  [--plugins-dir plugins/ui] \
  [--json]

# Fetch and validate live tokens CSS (optional DOOP_TOKEN env var sent as Bearer header, never logged)
bun tools/doop-sync/run.ts fetch-tokens --url https://doop.design --canvas 2Mw4H2grE_ [--json]

# Inspect declarative component metadata from `doop pull --ready --expand` (project dir with `.doop/state.json`, `--json` output, JSON manifest, or HTML file/dir)
bun tools/doop-sync/run.ts parse-pull --pull ./designs [--canvas 2Mw4H2grE_] [--json]

# Preview or apply token updates from snapshot or live Doop API
bun tools/doop-sync/run.ts sync-tokens --snapshot snapshot.json [--write]
bun tools/doop-sync/run.ts sync-tokens --url https://doop.design --canvas 2Mw4H2grE_ [--write]

# Dry-run Storybook -> Doop metadata plan (never writes to live Doop; rejects --write and --url)
bun tools/doop-sync/run.ts sync-storybook --snapshot design/doop-snapshot.json [--manifest design/doop-manifest.json] [--plugins-dir plugins/ui] [--dry-run] [--json]
```

## Semantics & Safety

- **Per-component revisions:** `ClassifiedComponent.revision` records each component's normalized revision, and `revisionMismatches` checks pinned `approvedRevision` for both `synced` and `draft` manifest entries.
- **Suspicious uniform revision detection:** `drift` emits `components.revisionWarnings` (and exits `1`) when:
  - `matches_snapshot_revision`: 2+ components all share top-level `snapshot.revision`;
  - `uniform_export_timestamp`: 2+ components all share an identical `snapshot-*` / `export-*` / ISO timestamp revision;
  - `uniform_component_revision`: 3+ components all report the exact same revision string/number.
- **Read-only & zero JS execution:** never evaluates JS/TS from Doop designs or `doop pull` outputs. Supports the official `@doop-design/cli` `.doop/state.json` + `.doop/config.json` layout and `doop pull --ready --expand --json` envelope (`ok: true`), refuses executable file paths (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.tsx`, `.jsx`), parses HTML metadata structurally with Bun's `HTMLRewriter` (ignoring comments, `<script>`, `<style>`, `<textarea>`, `<title>`, `<template>`, and `<noscript>`, and rejecting conflicting `doop:*` meta tags), blocks symlinks escaping a pull directory, and enforces per-file/response size caps (512 KiB pull metadata, 2 MiB streaming HTTP CSS cap).
- **Input & HTTP hardening:** allows only `http:`/`https:` base URLs without embedded credentials/query/hash, rejects redirects (`redirect: "error"`), requires `Content-Type` to be `text/css` or `text/plain` (rejects missing header), validates fetched CSS identically for both plain and `--json` `fetch-tokens` output, rejects conflicting dark media/selector blocks, resolves dark-block `var()` aliases against base `:root`, blocks prototype-pollution keys (`__proto__`, `constructor`, `prototype`), rejects control characters, and restricts `sourcePath` to safe relative paths without URL schemes, absolute prefixes, or `..` traversal.
- **CSS scanning & safe writes:** tracks nested `:root`, `:root[data-theme="light"]`, `@media (prefers-color-scheme: dark)`, and `[data-theme="dark"]` / `[data-doop-theme="dark"]` blocks, normalizes colors and `var(--...)` aliases, validates the entire sync plan before writing, and re-parses rewritten CSS to verify structure is preserved.
- **`code_only` tokens:** CSS tokens absent from the Doop snapshot are listed under `codeOnly` and are **not** treated as drift or deletion errors.

## Screen contracts

The screen gate compares the UI Kit instance tree against exported Doop
references. The existing component and token checks cover the UI Kit itself.
Screen results include slot, component identity, declared props and bounds.
A loopback-only inspection mode marks component boundaries and slots.

Keep live routes and fixture actions in `design/doop-screen-routes.json`.
Group desktop and mobile frame IDs under one fixture. The seed operations and their saved record IDs live in `design/doop-screen-fixtures.json`. Braced IDs in routes
refer to records created through the compiled server's operations. A reference
without a binding is imported on its own and reported as unbound.
Frame IDs named by a fixture are included even when Doop marks them as Draft.
For an export curated to contain application screens, use `--include-draft` to
retain draft states that still need a fixture. A tall Doop artboard can supply
the reference for the shorter browser viewport at the same width when it is
the only frame of that width in its fixture.

```sh
bun tools/doop-sync/run.ts screen-spec \
  --snapshot doop-all-screens-inspect.json \
  --snapshot doop-entity-page-r21-inspect.json \
  --snapshot doop-live-drafts-inspect.json --include-draft \
  --routes design/doop-screen-routes.json --write
node_modules/.bin/prettier --write design/doop-spec/*.json
```

The generator reads only local JSON and writes the contracts and their
index to `design/doop-spec/`. Use `--out` to preview in a separate directory
or omit `--write` to print the index.

In the test box, set `MADARCH_TEST_PG_URL` to an empty disposable PostgreSQL
database and choose an installed Chromium executable.

```sh
bun run build
bun run check:doop-screen --chromium /path/to/chromium > screen-report.json
bun run check:doop-screen --screen entity-page --chromium /path/to/chromium
bun run check:doop-screen --chromium /path/to/chromium --self-test
```

Add `--screenshots DIR` to retain rendered screens. The report covers both
viewports in light and dark, and exits with status 1 for drift, missing
references or unbound screens. The self-test runs without PostgreSQL and
injects five independent defects, including markup outside the UI Kit.

Before merging any PR that can change the rendered application, run the full
`bun run check:doop-screen` matrix against the compiled PR in the test box.
Publishing the `Doop screen contracts` GitHub Actions workflow is a separate
step pending the owner’s decision on granting the GitHub App the `workflows`
permission.
Resolve every reported mismatch, missing reference or unbound state before
merging a UI PR.
