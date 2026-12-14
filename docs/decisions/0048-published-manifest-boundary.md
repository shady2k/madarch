# 0048. Product declarations are read from the published graph

Status: accepted
Date: 2026-12-13
Work: ALX-3974, ALX-3978

## Decision

`src/graph/manifest-publication.ts` owns validation and graph publication. The daemon, refresh watcher, standalone store initialization and reset invoke that owner. The watcher gets relative plugin watch paths from the owner. The manifest mechanism serves explicit authoring, such as checkout provisioning, starter files and catalogue language edits. A saved catalogue language is published by the owner. The language requested for one fill belongs to the run.

The wiki, GraphQL, fill planner and runtime read declarations through `readPublishedManifest` or `readPublishedManifestWithRevision`. Linked repository bindings and plugin locks come from the publication. Repository bytes come from the commits pinned for the run. Stage preparation requires a published catalogue for a product checkout.

A fill uses one catalogue for its selection, run admission and execution. Its revision carries a graph timestamp and the recording cutoffs of the contexts that supplied the catalogue assertions. The admission confirmation from ALX-3969 checks the current published plan and preserves the existing conflict response. A confirmed run verifies the current plan at first claim, then execution and retries use its accepted publication.

## Diagnostics and enforcement

Before publication, workspace identity supports store routing and discovery. It exposes ID, name and location. Narrow filesystem probes classify a directory, report catalogue presence and invalidate the HTTP product cache. Source admission uses published repository bindings.

The `product-file-readers` architecture rule checks all of `src/`. The rule verifies that its symbols are exported and its paths and allowance scopes resolve. It detects raw reader calls and dependencies, parser use, and direct file reads and probes for product declarations. Allowances identify the publication mechanism, explicit authoring, built-in catalogue asset parsing and named diagnostics. Tests exercise each scoped allowance from a sibling call site and cover the supported bypass forms.
