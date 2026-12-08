# The frame writes no page beside the product's templates, and its knip gates read the real entry points

Change: ALX-3183
Base: 783d5611992d04cf75c64586943329959fad1a34
Tasks: madarch-64o5.222
Kind: behavior

## Intent
The frame carried a second surface beside the page mechanism of decision 0036: a Problems page and a Logs page written by
hand in the app for products whose files held no `problems` or `logs` template, a selection alias at `/p/fill` for the
catalogue's selection mode, and a «rebuilding» placeholder for a section whose page did not exist yet. Every one of them
was a page the product's own templates already draw, and each kept a second answer alive at an address the templates had
taken over (ALX-3153, the Architect's audit).

This change removes those three surfaces, so the frame's page slot holds one page — the kit's review surface, which
reviews the components and not the product's kinds — and every other page is the product's answer, composed from the
templates its files hold. The selection mode stays a slice of the catalogue page at `/p/catalogue?select=1`; `/p/fill`
names no page any more, and the app says so in its own words instead of serving the catalogue there.

The same barrier is kept from coming back by a ratchet: `check:ui` reads the page slot of `app.tsx` as an AST, allows the
kit's page only, counts the pages the app writes beside the templates and holds that count against
`.architecture/ui-template-pages.json`, which only shrinks. `--prune` records a smaller count and `--base-guard` refuses a
grown one on a branch.

The knip and reachability passes now read the plugins' real entry points — the seven `entry.ts`/`main.ts` files their
manifests name — instead of leaving `plugins/` outside both passes, and the production code that only the tests reached
(`byUsagePlace`, `classOfPath`, `excludedPath`) is gone together with the unused `liquidjs` dependency.

## Out of scope
- The MCP registry itself (ALX-3151): the `one-mcp-registry` rule already refuses a tool declaration outside `src/mcp/`,
  and no MCP tool is touched here.
- `referenceOf` in `src/graph/plugin-turns.ts`: knip hides it behind `ignoreExportsUsedInFile` because the function calls
  itself, and removing it means rewriting six test calls onto `referencesOf`, which compares the production path with
  itself. It stays for the next slice of this work, with its own task.
- The broad `scripts/*.ts` entry in `knip.json`: narrowing it needs the full list of real callers and a decision about the
  hand-run tools nobody calls (`reference-graph-*.ts`, `template-check.ts`, `likec4-check.ts`, `mermaid-check.ts`), so it
  stays, and the next slice carries it.

## Rationale
A page belongs to the product's files. The frame already composes every page from them (decision 0036, sections 6 and 7),
so a hand-written page in the app was reachable only where the templates said nothing — which made the product's own
declaration weaker than the frame's guess, and kept two answers at one address for the same reader: a product with a
`problems` template drew its own listing, one without it drew the frame's findings page, and the two diverged with every
change to either. The alias at `/p/fill` had the same shape: the catalogue's selection mode is a slice of the catalogue
page, and an alias for it was a second address for one page.

The count is a ratchet rather than a rule because the honest state today is zero, and a rule that forbids the slot
outright would have to allow the kit's page anyway: a frozen count that only shrinks says the same and also refuses a
return through the frame without a decision.

## Changes to requirements
- product-wiki/entity-catalogue: the selection mode is a slice of the catalogue page at `/p/catalogue?select=1`; the
  address keeps the path it stands at and every parameter the slice does not own, and `/p/fill` is no page any more.
- decision 0036's page mechanism (sections 6 and 7): the frame's page slot holds the kit's review surface and nothing else,
  and every other page is composed from the templates the product's files hold. Decision 0020's kit page is unchanged.

## Preserved contracts
- product-wiki/result: a product with no `problems` or `logs` template still opens its home and every section it holds, and the address of a missing template says what its page's findings are, never a blank page.
- product-wiki/live: a change notice still reads the page in front again, at its own route.
- product-wiki/logs: every log madarch keeps is still one page with one read route, its viewer, filters and live tail, drawn by the product's `logs` template; a product whose files hold no such template states that finding at `/p/logs`, and the frame writes no page of its own beside it.

## Coverage
- product-wiki/entity-catalogue: test
- product-wiki/logs: test
- product-wiki/result: test
- product-wiki/live: test

## Where it is seen

Kind: screen
Place: a served product's wiki — the Problems and Logs pages of a product that holds those templates, the catalogue's selection address, and `/p/fill`, which no longer opens the catalogue
Mockup: docs/prototypes/frame-page-slot.md

1. A reader walks the sidebar to «Проблемы»: the product's `problems` template answers at `/p/problems` with its own title
   and listing, and no error stands on the page.
2. A reader opens `/p/logs`: the product's `logs` template answers with the kit's log viewer, and no error stands.
3. A reader opens `/p/fill`: the page says no template is called `fill`, and the selection mode lives at
   `/p/catalogue?select=1`.

## Blocking questions
None.

## Design and decisions
One place decides what a page is: the `page` slot of `App` in `wiki/app/src/app.tsx`. `templatePages` in
`scripts/check/architecture/ui.ts` reads that slot as an AST and follows the page wherever the slot really draws it: the
branches of its initializer (`cond ? null : manual`), the module's own variables to what they hold (`const manual =
<ProblemsPage />; const page = manual`, and `const page = <>{manual}</>`), and every component in the container `{page}`
stands in, a value handed in through `{manual}` followed as the variable it holds. `KitPage` and the frame's own parts of
that container (`PageBreadcrumb`, `PageLoading`, `PageView`) are allowed; every other component is reported at its line. A
module the gate cannot read — no `page` variable, or a second shadowed one — is refused rather than counted as zero, so a
renamed slot cannot pass silently. `scripts/check-ui-architecture.ts` holds the count against
`.architecture/ui-template-pages.json`: the adoption starts at zero, the debt list and the page count are independent
refusals, and `--prune` is the one mode that writes a smaller list and a smaller count down. The negative tests stand in
`test/ui-architecture.test.ts` beside the existing UI rules, including a fixture repository the guard and `--prune` run
against; a product whose files hold no `problems` or `logs` template no longer reaches a frame page, because none exists.

The plugins' entry points come from their manifests — the file each `plugins/*/plugin.json` names in `entry` (seven in this
tree: `entry.ts` for four plugins, `main.ts` for three) — and both `knip.json` and `knip.production.json` name exactly
those files as entries and hold `plugins/**/*.ts` as project files, so a plugin's unused export is a finding like any
other module's; a glob that also made a helper an entry would hide its dead exports, because knip skips the export checks
of an entry's own file. `scripts/check/architecture/reachability.ts` holds both passes to the manifests' `entry` fields
before knip runs, counts `plugins/` as the product's code, and is tested end to end on a fixture whose plugin module and
export only a test reaches.

## Acceptance evidence
In the box (`alx3157-cli`), on this change's tree: `bun run check` green as a whole — `tsc --noEmit`, the architecture
check, `check:ui` (0 violations, 0 pages written by the app against a frozen 0), catalog, workflows, slow-tests,
quarantine, `check:tests` (0 violations) and the SQL budget; `wiki/app`'s own `bun run check` green and its `address`,
`i18n`, `components/logs` and `app.test.tsx` suites green; `test/ui-architecture.test.ts` (25 cases) and the
`glob-parity`, `glossary-usages`, `manifest-kind-exclude` and `ui-architecture` files (35 cases) green. The browser
acceptance (`MADARCH_WIKI_E2E=1` over the built app, a real server and Chromium) adds one case to
`test/wiki-catalogue-e2e.test.ts`: the sidebar walks to «Проблемы», the template's own title and listing stand at
`/p/problems`, `/p/logs` renders the template's log viewer, and no console error is raised.

Four cases of that file — «active sidebar row draws its outline» — fail on their own defect, not on this change: the
navigation's path is built with a doubled slash in `app.tsx`, so no sidebar row carries `aria-current` on any page. It is
filed as `madarch-lwouu` and stays outside this change.

## DONE WHEN
A reader of a product that holds `problems` and `logs` templates reads both pages with no frame page beside them; `/p/fill`
names no page and the catalogue's selection mode lives at `/p/catalogue?select=1`; `check:ui` reports the app's page count
against a frozen zero and refuses any growth; and knip and reachability read the plugins' entry points from their
manifests, with no production code reachable only through the tests (the one deferred case, `referenceOf`, is named in the
out-of-scope list above and stays the next slice's work).

