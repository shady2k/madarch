# Preserve wiki pages through UI Kit primitives

Change: madarch-sj9t
Base: c4ffe172974e3e664f965120e7de27cfbca44561
Tasks: madarch-sj9t
Kind: no-behavior

## Intent

Remove the wiki's existing UI Kit architecture exceptions by expressing page presentation through semantic variants of shared primitives. Preserve the pages' appearance and behavior.

## Rationale

Semantic UI Kit variants replace page-owned styling while preserving the existing rendered elements, classes and interaction paths.

## Out of scope

Strengthening the architecture gate and deleting unused primitives are separate work.

## Preserved contracts

- product-wiki/reading-typography: pages retain the shared tokens and presentation.
- product-wiki/shell: navigation and page content retain their interaction and layout.
- product-wiki/architecture: diagrams retain rendering, theme and navigation.
- product-wiki/overview: the first-run guide retains its content and actions.

## Coverage

- product-wiki/reading-typography: static, test, review
- product-wiki/shell: static, test, review
- product-wiki/architecture: static, test, review
- product-wiki/overview: static, test, review

## Where it is seen

Kind: internal
Place: UI Kit architecture checks
Reason: this refactor preserves the existing wiki screens.

1. Open the wiki and its first-run guide, catalogue and run pages; verify their controls and content remain unchanged.
2. Open a diagram and verify its theme and element navigation.

## Blocking questions

None.

## Design and decisions

Keep styling in existing UI Kit components with explicit semantic variants; do not pass arbitrary page classes through the boundary.

## Acceptance evidence

- `bun scripts/check-architecture.ts --rules ui-kit-only` finds no ui-kit-only violation, and the baseline's 65 ui-kit-only entries are removed with this change.
- `cd wiki/app && bun run check` passes: the type check and the UI architecture check report no violation.
- `cd wiki/app && bun test` passes: 320 tests across 47 files.
- `cd wiki/app && bun run build` builds the app.

The assembled change's real-browser walk stays with the stage's acceptance (ALX-2963).

## DONE WHEN

The architecture baseline contains no ui-kit-only exceptions and the wiki's existing behavior is preserved.
