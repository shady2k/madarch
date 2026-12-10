# The locale gate reads the app's own table of rows, so no call needs an exception

Change: wiki-i18n-gate-rows
Base: ebd67c6a4d42d7a7163ccbb6e8794a2b676f96e4
Tasks: madarch-every-locale-key-exists-ot8tv
Kind: no-behavior

## Intent
The locale gate of ALX-3463 refuses a `t(...)` call whose key it cannot read. A page that names its words through its own array of object literals — `PARTS.map((part) => t(part.label))` on the run page's token bar and the kit page, `for (const counter of COUNTERS) { t(counter.key) }` on the logs page — was refused for a key it does state plainly, so `main` went red after #587 and the logs page stood behind the one entry `UNREADABLE_EXCEPTIONS` held. The gate now follows that shape: an array literal of object literals the file declares is a table of rows, the first parameter of a `map`/`flatMap`/`forEach` callback and the loop variable of a `for...of` stand for one of its rows, and a read of one of its columns contributes every literal that column holds in both catalogues. A table the check cannot stand behind stays a refusal, never a pass. The name resolves through TypeScript's own checker to the declaration the file's reader means, so a parameter named like the table, or a callback parameter that shadows the iteration variable, is no read of that table; and only a `const` the file never writes to — by a mutating method, by an assignment to it or to a property of it, or by a call that takes it — is a table the check stands behind, so no word written after the declaration escapes.

## Out of scope
- The catalogues: no word is added, removed or edited.
- A table built at run time, imported from another module, or indexed by a value the file does not declare: the gate still refuses it, as before.
- The other shapes the gate reads (`planLabels[entry.label]`, wrappers over `t`, templates, conditionals, fallbacks).

## Rationale
The refusal exists so no key is skipped silently. An exception entry would have kept the gate blind to the two pages and grown a list the project keeps empty; reading the shape keeps the gate's own rule — a key it cannot read is refused — while the page states its words statically.

## Preserved contracts
- product-wiki/internationalization: test

## Coverage
- product-wiki/internationalization: static, test, mutation, review

## Where it is seen
Kind: internal
Place: the build's locale gate, run by the app's check and by CI
Reason: the gate is a build check; a reader of the wiki reaches no changed screen, command or request.

1. A maintainer runs `bun run check:i18n` on the tree; the gate names every interface file and says the pages ask only for words both catalogues hold, where before it refused the token bar and the kit page.

## Blocking questions
None.

## DONE WHEN
`bun run check:i18n` passes on the tree of `main` that carries this change, `test/i18n-coverage.test.ts` holds the positive cases (a column read through `map` and through `for...of`) and the negative ones (a column one element lacks, states as no literal, or a table spread, mixed or shallow), `UNREADABLE_EXCEPTIONS` is empty, and the PR's CI is green.
