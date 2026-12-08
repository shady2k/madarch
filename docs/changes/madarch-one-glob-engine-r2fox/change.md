# Match plugin paths with minimatch

Change: madarch-one-glob-engine-r2fox
Base: 373d0e51458df48147d8472c24850a520c00d542
Tasks: madarch-one-glob-engine-r2fox
Kind: no-behavior

## Intent

The disk and Git producers apply the product's declared path patterns consistently using the same library. Previously their handwritten matchers did not support negation or brace alternatives. Patterns are compiled before walking paths; dot files are included, matching is case-sensitive and paths are repository-relative. A leading slash denotes the repository root. Each pattern, including a negated pattern, is independently matched and the set matches if any pattern matches.

## Out of scope

The manifest's own matcher is left unchanged until its concurrent change lands. The engine helper is deferred as an unused module fails the architecture gate.

## Rationale

Minimatch replaces handwritten parsing, and each isolated plugin carries its own locked dependencies. Existing source selection and class precedence remain in place.

## Preserved contracts

- product-repository/manifest: the product declares paths and exclusions; its producers select and classify repository files from those declarations.

## Coverage

- product-repository/manifest: test

## Where it is seen

Kind: internal
Place: Git and disk producer path selection during a fill
Reason: No interface changes; the correction makes declared path patterns select the intended files.

1. A person declares a file exclusion and fills a repository; both producers apply the same pattern to its paths.

## Blocking questions

None.
