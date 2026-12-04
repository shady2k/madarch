# Three gates hold the page's picture and its catalog to the contract the wiki already states

Change: madarch-47vw.22
Base: 6d7f549cdeb7a9658248641721bf5a15d465f597
Tasks: madarch-47vw.22
Kind: no-behavior

## Intent

ALX-2784 was rejected on the stand `35911d404`, and the owner's approved package asks for gates beside the fixes: the same
mistakes must fail in CI rather than reach a reader. This change adds three, each in a check the repository already runs,
and nothing a reader sees changes with it.

- **The app draws no picture of its own (`bun run check:ui`).** The UI check reads every production module of `wiki/app/src` — TypeScript as well as TSX — and refuses an SVG surface or a canvas outside the kit, a stray SVG mark, the factories that make one (`createElementNS`, a drawing `document.createElement`, `getContext`, `new OffscreenCanvas`), SVG or canvas markup written as a string, and an import of the kit's drawing primitives into a page module. The kit (`components/ui/`) keeps its icons, its shell mark and its surfaces, and the kit's review page
  (`kit-page.tsx`) keeps showing them; the four drawing rules take no baseline, so `.architecture/ui-violations.json`
  cannot accept one.
- **A template keeps the page's diagram and states its facts once (`bun run check:catalog`).** The catalog check now reads
  the product's `templates/` with the reader and the resolver a served page uses, without a fill and without a database,
  and reports the template's own refusals, its inheritance's, a query that asks only `__typename` (an alias or an inline
  fragment asks the same), a section the page puts behind a press without the words of its press, a second `facts` grid
  one after the other — a title lifting nothing — and a template that replaces the page's `diagram` with a component of its
  own; the template files are found as the publication finds them (`.yml`, nested folders), and a temporary product is
  removed whatever the answer.
- **The names a page draws with grow only by the owner's decision (`--base-guard`).** The architecture check's base guard
  now reads six exact sets at the merge base and on the branch — the components a template may name
  (`COMPONENT_NAMES`), the renderers a diagram opens on (`DIAGRAM_RENDERER_NAMES`), the formats the
  `/render/diagram` request takes and the read worker dispatches, the renderer ids the app offers a reader (`TABS`) and
  the modules that render a picture (`components/diagram-panes/*-pane.tsx`) — and a name the branch adds fails unless a
  commit of the branch carries `Owner-decision:` naming that entry and its type as one pair. Leaving a name out passes:
  this change's neighbour removes the self-written `entity-relations` renderer. A set the guard cannot read fails the
  run.

## Rationale

Kind `no-behavior`: no requirement moves. Decision 0033's UI boundary already puts every surface in `components/ui` and
every picture in the server's renderer; decision 0036, sections 7 and 8, already states that the page's `diagram` section
shows the picture the server rendered in LikeC4, Mermaid or archify, and that the app lays nothing out; the catalog pages
`product-wiki/catalog` already owes its check; and the owner's own words of 2026-12-04 ask that a self-written renderer,
a swapped `diagram` or a placeholder query fail rather than ship again.

The two rules the catalog check gains are the ones ALX-2784 names, read from the tree rather than from a list written for
the gate: `placeholderQueries` is the server's own function, moved to the gate only in where it runs, and the resolver is
`resolveTemplate`, so a template is judged after its inheritance, exactly as the app composes it.

**The grid rule reads every second grid, and the two pages it caught now state their facts in the way it asks (review
finding 2).** ALX-2784 says the catalog check refuses "two `facts` sections one after the other", and the review of the
first draft refused the exception this record argued for: a title does not lift the rule, because two grids in a row read
as one list however the second is headed. The rule now has no title condition. The two pages it caught are the file page
and its catalogue page, and both keep every fact they stated:

- `catalog/templates/pages/code-file.yaml` keeps its localized `Last change` grid and its `Authors` table, ordered
  `facts → authors → latest`, so a substantive section of the page stands between the two grids.
- `catalog/templates/pages/catalogue-code-file.yaml` keeps both counts and their localized labels — `Files` (`Сейчас в
  репозиториях`) and `Over the whole history` (`Всего за историю`) — and orders `facts → byLanguage → count → byFolder →
  historyCount`, so each count stands after a substantive section of its own.

The database page's untitled `indexCount` grid stays PR C's, and the three diagram swaps stay PR A's: this change only
refuses them, and it neither rewrites those templates nor hides them behind a title.

**The UI rules read the acts that make a picture, not the words that mention one (review finding 5).** An SVG surface is
the finding, not each mark inside it: one picture is one problem. `text`, `title`, `desc` and `image` are left out of the
set because each is an HTML element of its own outside a drawing. The kit's exceptions are named by module, not by folder:
`components/ui/drawing.tsx` (the kit's drawing parts and the DOM the renderer panes mount), `components/ui/shell.tsx` (the
brand mark) and `components/ui/diagram-viewport.tsx` (the frame a registered renderer's picture stands in); any other
module under `components/ui` is read like a page, so a new kit component that draws an SVG surface is refused there too —
whether it is written as `.tsx` or as `.ts`, which the gate's own walk reads as it reads a page's module. A
namespace import of the kit's drawing parts, used as a JSX element, is refused as a named one is. React's own element
factory — the namespace's method, or `createElement`/`jsx` imported from `react` or `react/jsx-runtime` — is refused for a
drawing tag or a computed one and passes a component of the app's own.
`createElementNS` is refused in the SVG namespace or for a drawing or computed element and passes the XHTML elements the
app's DOM work builds; `getContext` is refused for the drawing contexts (`2d`, `webgl`, `webgl2`, `bitmaprenderer`, `webgpu`)
and passes an element's own `getContext()` method; markup is refused where it is put into the DOM (`dangerouslySetInnerHTML`,
`innerHTML`/`outerHTML`, `insertAdjacentHTML`, `document.write`), so a literal SVG tag in help text, a selector or a
sentence is no picture. Every reproduction the review names is a regression case in `test/ui-architecture.test.ts`.

## Out of scope

- **PR A (`madarch-47vw.22`'s neighbour, ALX-2787).** The vendor update to `archify erd`, the database and table ER
  sections, the index page's exclusion mechanism, the removal of `entity-relations` and the deletion of the drawing parts
  only it used. This change only refuses what A removes; it does not remove it.
- **PR C (ALX-2789).** The database list, the database page's single facts grid, the disclosures' words, the sticky table
  header and the catalog grouping. This change only refuses what C fixes.
- **The stand and the visual acceptance** (ALX-2790), and the owner's confirmation of the screenshots.
- **A renderer the owner may want later.** The base guard does not forbid one: it asks for the owner's decision naming it.

## Preserved contracts

- product-wiki/app: the wiki is still madarch's own served app; the check reads its sources and changes no byte of what it draws, and the drawing rules leave the kit's own surfaces and icons alone.
- product-wiki/presentation: a kind's declaration still chooses its card and its history page; the templates the gate reads are the product's own, and the gate refuses only what the page contract already refuses.
- product-wiki/views: the views, the listing and the places a kind gets still follow its declaration; the diagram a page draws is still the one its `diagram` section names, and no template may replace it with a component of its own.
- product-wiki/catalog: the starter set still holds the whole entity catalog, and its check now also reads the page templates the set writes, naming the file and the line.
- wiki/diagrams: a page still shows its picture in the formats the HTML renderer draws, and the three renderer panes are still the app's whole drawing.

## Coverage

- product-wiki/app: test
- product-wiki/presentation: test
- product-wiki/views: test
- product-wiki/catalog: test
- wiki/diagrams: test

## Where it is seen

Kind: internal
Place: the repository's own checks — `bun run check:ui`, `bun run check:catalog` and `bun run check:architecture-base` on a
  change that draws a picture by hand, swaps a page's diagram or adds a component the owner has not named
Reason: the change adds no screen, route, string or control: it makes an existing check refuse what the wiki's own contract
  already refuses. What a person now sees is a red check naming the file and the line instead of a page that broke the
  rule, so the record is the check's own output and the fixtures beside it.

1. Render an SVG surface in a module of `wiki/app/src` and run `bun run check:ui`: the run names the file, the line and the rule, and exits 1.
2. Replace a page's `diagram` section with another component in a template and run `bun run check:catalog`: the run names
   the template, the section and the component, and exits 1.
3. Add a component name to `COMPONENT_NAMES` and run `bun run check:architecture --base-guard`: the run names the entry
   and asks for an `Owner-decision:` line naming it; a commit carrying that line passes.

## Blocking questions

None.

## Design and decisions

**Where the rules live.** The two template rules and the gate's reading of `templates/` stand in
`scripts/check/templates/contract.ts`, not in `src/graph/template-check.ts`: the server's own check validates the compiled
operation against the product's schema, while a gate that reads a folder without a graph is a check of the repository, and
`no-unreachable-code` would rightly report an export only a script reaches. `placeholderQueries` stays where the server
uses it and is read from there.

**The stdin-free reading, through the one discovery the publication makes (review finding 3).** `bun run check:catalog`
already writes the starter set into a temporary product (or takes `--folder`); the gate finds that folder's templates
through `templatePathsBelow`, the same function `manifest-publication.ts` reads its template files with — every `.yaml` and
`.yml` file below `templates/`, a nested folder's included, named by its path below the folder — reads each with
`readTemplate`, resolves the whole set, and reports the findings with the file the section is written in and its line. A
product folder the check is given now finds `templates/sub/chart.yml` where a served page would. No database, no fill, no
graph.

**A temporary product is removed whatever the answer (review finding 8).** The exit code is returned after the removal in a
`finally`, and a starter set that cannot be written removes the folder it began, so a red run leaves no
`madarch-catalog-*` folder behind.

**The base guard reads declarations, not a list (review findings 6 and 7).** A component joins
`src/page-contract/schema.ts`, a renderer joins the manifest's `DIAGRAM_RENDERER_NAMES`, a format joins the
`queryRequests['render a diagram']` enum and the read worker's dispatch, a reader's choice joins the app's `TABS`, and a
rendering module is a file in `components/diagram-panes/`. The guard parses those six with the TypeScript API — `git show`
of the base revision's file, and the working tree — and compares the name sets. A set stated as a spread is read through
its array, literal or a constant of the same file; a spread from another module, a call or any other declaration the guard
cannot read is a diagnostic of its own and fails the run, never a silent empty set. `DIAGRAM_RENDERER_NAMES` is the
registry the other points answer to: the tabs, the rendering modules, the request's formats and the dispatch may state a
subset of it (`echarts` is a product's engine the wiki opens no tab for) and no other name. The dispatch is read whole or
not at all: its `===` comparisons and the cases of a `switch` on the same field are the names it branches on, and a case
that is no string literal is a diagnostic even beside a comparison the guard did read. A declaration the base states that
the branch leaves without one the guard can read is a diagnostic too, never an empty set; only a file or folder the branch
removes is the names left out.

An `Owner-decision:` line approves the **exact pair** it states: the entry's kind's word and its name stand together as
one pair — only an article or a quote parts them — an approving act (`add`, `allow`, `register`, …) opens the claim before
it, and neither a negation nor a comparison stands in the way. So `add the component custom; existing renderer archify
stays` approves the component and never a renderer named `custom`, `do not add the renderer custom` approves nothing,
`refuse the renderer "custom", add the renderer "erd"` approves `erd` alone, `add the component "panel", compared with
renderer "custom"` approves the component and only describes the renderer, and `add the renderer "standard" but not
"custom"` names no renderer named `custom` at all. A decision naming another entry, or naming no type, does not pass; an
entry of a kind the base does not state at all is adoption, and nothing is reported as gained from a base that states none
of the sets.

**One nonblank title selection, and the disclosure's accessible name is tested in the DOM (review finding 4).**
`titleIn` in `src/page-contract/template.ts` is the one selection the template's validation (`holdsTitle`), the page's
composition and the disclosure's rendering make: a translation of spaces is no word, and the next language answers. A
template validation and a page therefore read the same title; a blank, whitespace-only or absent translation falls back to
the words beside it, and a section whose every language is blank is refused for a press it cannot name. The app's page test
asks the rendered disclosure for its accessible name — `aria-labelledby`, then `aria-label`, then the summary's text — in
English and Russian, with a full title, a blank and a whitespace-only translation, an absent translation and a blank
English beside a Russian one, and asserts the name is that nonblank word, that no `aria-label` overrides it, and that a
section the template never titled is drawn open rather than behind a wordless press.

## Acceptance evidence

Every command ran in box `alx2609-r-gates` (2 vCPU, 4 GiB, image `madarch-3`) on the worktree
`/work/madarch-47vw.22-review` — the reviewed candidate `4b89f62db885fa990efd3b477938b84ee2be3c21` plus this record's
two commits — each with its own exit status. The base the gate compares against is `35911d404…`, the candidate's own base
and `origin/main`.

- **`bunx tsc --noEmit` — exit 0.**
- **`bun run check:architecture` — exit 0:** 494 violations found, 494 listed; `--base-guard` exit 0 with
  `the list gained no entry since 35911d404…` and `0 drawing names gained since 35911d404…`.
- **`bun run check:ui` — exit 1, one finding, PR A's file only:**
  `wiki/app/src/components/entity-relations.tsx:25: drawing-primitive: the app draws a picture of its own here`. Removing
  the self-written renderer — A's own change — leaves the kit's three named drawing modules and no finding. That the kit
  narrows to three modules is what the new cases prove: a `<svg>` in `components/ui/carousel.tsx` or
  `components/ui/panel.tsx` is refused.
- **`bun run check:catalog` — exit 1, exactly four findings, every one of them in A's or C's file:** the templates at
  `catalog/templates/pages/code-database.yaml:63` and `code-table.yaml:39` and `code-index.yaml:9` (three `replace: true`
  swaps of the page's diagram) and `code-database.yaml:48` (the two grids `facts` and `indexCount` one after the other).
  Neither the file page nor the catalogue page appears any more: both are reordered as the rule asks (finding 2). A
  product folder whose `templates/extra.yml` and `templates/sub/chart.yaml` ask only `__typename` is refused at both
  paths (finding 3).
- **`bun run check:slow-tests` — exit 0:** `slow tests: 68 listed, 580 measured files, no finding`. The row this change
  owes is `test/drawing-names-guard.test.ts: 11848` — measured alone by the documented command
  `scripts/plugin-sandbox-cgroup.sh bun run test --only test/drawing-names-guard.test.ts
  --timings=.github/workflows/single-file-timings.json --update-timings`, which preserves every other row.
- **`bun run check:workflows` — exit 0** (4 workflows); **`bun run check:tests` — exit 0** (0 violations);
  **`bun run check:quarantine` — exit 0**.
- **`bun test test/drawing-names-guard.test.ts`** — 14 pass, 0 fail, 95 expect() calls, 12.3 s: the twelve reviewed cases
  plus the spread/diagnostic and the alternate-entry-point cases and the exact-pair cases.
- **`bun test test/ui-architecture.test.ts`** — 23 pass, 0 fail, 175 expect() calls, 8.3 s: the kit-module, namespace,
  React-factory, `getContext`, XHTML and markup-insertion cases included.
- **`bun test test/page-contract.test.ts`** — 30 pass, 0 fail, 178 expect() calls, 15.5 s, the blank-title selection case
  included.
- **`bun test test/catalog-check.test.ts`** — 18 pass, 1 fail, 39.1 s: the failing case is the existing `the starter set
  madarch init writes passes`, red only on A's and C's four findings above; every case this change adds passes, and the
  file pays for two CLI runs where it paid for eleven (`test/catalog-check.test.ts`'s own slow-list obligation is reduced
  with it).
- **`wiki/app`: `bun run check`** — the TypeScript half passes; the UI half reports A's one finding above.
- **`wiki/app`: `bun test src/page.test.tsx`** — 38 pass, 0 fail, 156 expect() calls, 11.1 s, the blank-translation
  disclosure cases included.

**The resume corrections (ALX-2806), on `d0beba348` plus this change.** Three of the findings above still reproduced
through the entry functions in a clean copy, and one blank line stood at the end of `src/page-contract/compose.ts`. All
were corrected on the reviewed candidate and rechecked in box `alx2609-r-gates` on the worktree `/work/alx2806-resume`, a
clean copy of the delivered commit:

- **Finding 5.** `uiViolations` returned nothing for a `.ts` module under `components/ui` before it looked at the drawing
  rules. A module the page rules skip is now read where it can draw: `wiki/app/src/components/ui/new-canvas.ts` making a
  canvas is `drawing-factory`, and the gate's own walk (`scanUi`) finds it. Cases: `test/ui-architecture.test.ts`.
- **Finding 6.** The read worker's dispatch is read whole: a `switch` on `format` states the formats of its cases beside
  the `===` comparisons, a case the guard cannot name is a diagnostic even when a comparison was read, and a declaration
  the base states that the branch leaves unreadable is a diagnostic rather than an empty set. Cases:
  `test/drawing-names-guard.test.ts`.
- **Finding 7.** An owner decision approves one explicit pair: the kind's word and the name stand together, an approving
  act opens the claim, and no negation or comparison stands in the way. `add the component "panel", compared with
  renderer "custom"` no longer approves renderer `custom`, and `add the renderer "standard" but not "custom"` no longer
  approves `custom`; mixed affirmative pairs still approve both. Cases: `test/drawing-names-guard.test.ts`.
- **`git diff --check`** against `origin/main` — clean: the trailing blank line of `src/page-contract/compose.ts` is gone.

Commands on the corrected commit, each with its exit status: `tsc --noEmit` exit 0; `bun run check:architecture` exit 0
(494 found, 494 listed) and `--base-guard` exit 0 with `0 drawing names gained`; `check:ui` exit 1 with A's one finding
(`wiki/app/src/components/entity-relations.tsx:25`); `check:catalog` exit 1 with exactly A's three diagram swaps and C's
`indexCount` grid; `check:workflows`, `check:slow-tests` (`68 listed, 580 measured files`), `check:quarantine` and
`check:tests` exit 0; `bun test test/drawing-names-guard.test.ts` 16 pass, 0 fail, 114 expect() calls, 11.8 s;
`bun test test/ui-architecture.test.ts` 24 pass, 0 fail, 178 expect() calls, 8.7 s. Both single-file rows were measured
again with the documented command: `test/drawing-names-guard.test.ts: 11821`, `test/ui-architecture.test.ts: 8696`.

## DONE WHEN

`bun run check:ui` refuses a picture the app draws itself — an SVG or canvas surface, a factory, markup in a string, or the
kit's drawing parts in a page module — and takes no baseline for it; `bun run check:catalog` refuses, with the file and the
line, a template that replaces the page's diagram with another component, a query that asks only `__typename` (an alias or
an inline fragment included), a second `facts` grid one after the other whatever its title, and a collapsed section
without a title; and
`bun run check:architecture --base-guard` fails when a component, a renderer, a reader's rendering choice or a rendering
module joins the tree without the owner's decision naming it and its type, while a name the branch leaves out passes. Every
rule has a fixture that fails on it and a case that passes beside it.
