# Preserve wiki pages through UI Kit primitives

Change: madarch-sj9t
Base: c4ffe172974e3e664f965120e7de27cfbca44561
Tasks: madarch-sj9t
Kind: no-behavior

## Intent

Remove the wiki's existing UI Kit architecture exceptions by expressing page presentation through semantic variants of shared primitives. Enforce the boundary for inline styling and manual element creation, and retire duplicate primitives while preserving reader behavior.

## Rationale

Semantic UI Kit variants replace page-owned styling while preserving the existing rendered elements, classes and interaction paths.

## Out of scope

A comprehensive UI Kit audit remains tracked by madarch-64o5.130.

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

### First slice

- `bun scripts/check-architecture.ts --rules ui-kit-only` finds no ui-kit-only violation, and the baseline's 97 ui-kit-only entries are removed with this change.
- `cd wiki/app && bun run check` passes: the type check and the UI architecture check report no violation.
- `cd wiki/app && bun test` passes: 320 tests across 47 files.
- `cd wiki/app && bun run build` builds the app.

The assembled change's real-browser walk stays with the stage's acceptance (ALX-2963).

### Second slice

[PR #499](https://github.com/shady2k/madarch/pull/499) delivers this slice.

- Gate 8 checks intrinsic JSX elements, explicit `className` and `style` props, React `createElement` calls, and direct `document.createElement` calls across wiki production modules outside the kit. The DOM allow-list covers the temporary download anchor and the two styles appended to the embedded LikeC4 shadow root.
- The gate tests cover JSX call sites, React import aliases, DOM calls in TypeScript modules, the scoped exceptions and attempts to create other elements beside them. The three new scenarios fail on the first slice's gate.
- `git grep` found preview-only consumers of `Figure`, `MetadataLine`, `OrderedList` from its standalone module, `Switch`, and `TableColumns`. The preview retains the drawing and caption in its own sample, uses typography's `OrderedList`, groups columns through `Table`, and drops the metadata-line and Switch examples.
- `SegmentedChoice` was the sole consumer of the local `ToggleGroup` wrapper. It now uses the same Radix root and items directly, with the same classes and selection behavior. Its control test covers the initial selection, repeated clicks, and disabled options.
- `DateTimeField` and `Toggle` remain in use through `LogViewer` for date-time filters and live following.
- In the Nomad box, `bun run check:architecture` reports 396 findings and 396 listed, with zero `ui-kit-only` findings. The base guards report no additions against the first slice. The architecture gate suites pass all 78 tests.
- The wiki type and UI architecture checks pass. `bun test` passes all 322 tests across 48 files, and `bun run build` succeeds.
- Gate 8 no longer stops at the `import` specifier or at the name `document`. A factory is any reading of `createElement` from a binding of `react` (a namespace, a destructuring, a member access, `await import('react')`), and of `jsx`, `jsxs` and `jsxDEV` from `react/jsx-runtime` and `react/jsx-dev-runtime`; a DOM call is any `.createElement` on a receiver other than the three allow-listed call sites, which stay as narrow as before. `createElement` reached through a template literal, and a JSX tag whose name is a capitalised binding or an object member holding a string, are refused too. Thirteen regression cases pin these classes, and each one fails on the previous gate.
- A spread hides page styling from the gate only when it can be read: an object literal or a local `const`. `Card` additionally publishes neither `className` nor `style`, so the compiler refuses the styling that a spread built at run time would smuggle in; `card.props.test.tsx` pins that contract with `@ts-expect-error` for the explicit, literal-spread and constant-spread forms, and it fails if the compiler ever accepts them again. Every other primitive keeps `className` and `style`: the kit composes itself through them (236 internal call sites in `wiki/app/src/components/ui/`), so refitting them at the type level is a rewrite of the kit rather than a boundary fix. The remaining shapes — an object assembled at run time, `createElementNS` and writes to `style`/`className` after the element exists — stay outside this change, as the review agreed.

## DONE WHEN

The architecture baseline contains no ui-kit-only exceptions and the wiki's existing behavior is preserved.
