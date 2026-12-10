# Product wiki

Capability: product-wiki

## Purpose
A product's wiki as its reader reaches it on their own machine: madarch's own
thin app (decision 0018), served by a local madarch, showing the product's
pages read from its working tree, so that what the person and their agent
write is what the wiki shows as soon as it is saved. The static site the wiki
capability builds stays as the read-only export.

## Requirement: pages — The product's documents are the wiki's pages
When a product's wiki is served, it shall have a home page naming the product
and listing its pages, and one page for every Markdown file under the
product's `docs/` folder and for `README.md` at its root when it has one, in
code point order of their paths. It shall read those two places and nothing
else: the skill set's tracker at the product's root, every other dot-folder
and every other folder are neither pages of the wiki nor read by it. A page's title shall be its first level-one
heading, else its file's name without its extension, and its address shall be
`/p/` and its path within the product. A page shall show its Markdown as
formatted text. A link from one page to another page of the wiki shall open
that page; a link to anything else shall be shown as its text. A home page of a product with no pages shall say that the product has no pages yet.





### Scenario: draft-pages
- Given: a draft whose `docs/vision.md` holds `# Vision` and whose `docs/notes.md` holds no heading
- When: its wiki is opened
- Then: the home page names the product and lists `Vision` and `notes`, and `/p/docs/vision.md` shows the document's text as formatted text
### Scenario: no-pages-yet
- Given: a product with no Markdown documents, with or without a product manifest
- When: its wiki is opened
- Then: the home page names the product and says it has no pages yet

### Scenario: link-between-pages
- Given: a product whose `docs/index.md` links to `vision.md` and to `../AGENTS.md`
- When: its index page is read
- Then: the link to `vision.md` opens the vision page, and the link to `AGENTS.md` is not a page of the wiki

## Requirement: overview — A product's home explains it before listing its groups
When a product's wiki has a normalized overview projection, its home shall
introduce the product on its first screen before listing document groups. The
optional response shape is `overview?: { audience?: string; problem?: string;
outcome?: string; currentMilestone?: { title?: string; state?: string;
nextStep?: string; path?: string }; errors?: { role: string; document: string;
section: string; message: string }[] }`; the existing top-level
`Product.audience` remains a compatible value and matches `overview.audience`
when both are present. The overview shall show the product name and the
audience, problem, outcome, current milestone title, state and next step
supplied by product data. Their normative document-and-section source mappings
are defined by `questions-and-overview`; the UI shall not infer identity,
vision facts, milestone state, document paths or workflow from engine defaults.
The projection is optional; when absent (including a manifestless product
response), the wiki shall not render the overview-facts block. If the
projection is absent but the legacy top-level audience exists, that audience
shall remain visible without an overview-facts block. A blank or whitespace
legacy audience and missing or blank facts within a supplied projection shall
be omitted without placeholder text. A milestone title becomes a link only when its path is safe and names a page
in the current wiki page list; missing data shall never create a blank link. A source path that is unsafe or does not name a served page shall be reported in the projection's `errors`; absent or empty sections remain absent without a fabricated value. The existing empty-home guidance remains available when a product has no pages.

### Scenario: manifest-overview-before-groups
- Given: a product whose response supplies audience, problem, outcome and a current milestone with title, state, next step and a safe page path
- When: its home is read
- Then: the first screen shows the product's supplied audience, problem, outcome, milestone title, milestone state and next step before the document groups, and the milestone title links to the supplied page

### Scenario: missing-overview-facts
- Given: a product whose overview fields are absent, blank or whitespace-only
- When: its home is read in English or Russian
- Then: missing fact rows are omitted without placeholders, and a milestone has no blank or unsafe link

### Scenario: production-overview-sources
- Given: a registry with independent document-and-section mappings for all six overview roles
- When: `GET /api/product` is read
- Then: each first paragraph supplies only its declared role, `overview.audience` matches the top-level audience alias, and a milestone path is returned only for a served wiki page

### Scenario: unsafe-overview-source
- Given: a registry whose overview source contains traversal or names a page outside the wiki's served page set
- When: `GET /api/product` is read
- Then: that source contributes no fact or link and the projection reports the source error without reading outside the product

### Scenario: legacy-audience-compatibility
- Given: a product response with the existing top-level audience and no `overview.audience`
- When: its home is read
- Then: the audience remains visible without requiring a nested projection

### Scenario: no-manifest-overview
- Given: an existing directory without manifest metadata and no pages
- When: its home is read
- Then: no overview-facts block is shown and the existing localized empty-home guidance remains

### Scenario: manifestless-legacy-audience
- Given: a manifestless product response with a top-level legacy audience and no normalized overview
- When: its home is read
- Then: the legacy audience remains visible and no overview-facts block is shown

### Scenario: blank-legacy-audience
- Given: a product response, with or without manifest metadata, whose top-level legacy audience is blank or whitespace-only and has no normalized overview
- When: its home is read in English or Russian
- Then: no audience placeholder or overview-facts block is shown

## Requirement: shell — The reading shell holds the navigation, the document and the panel place
When a product's wiki is served, its pages shall be shown in a reading shell: a left navigation holding the product's name and its documents grouped by kind — the kind a page's path names, pages outside a kind by themselves — with the current page marked visually and by its accessibility attributes, and every page of the wiki one click away from it; each group heading shall link to a generic page at `/g/` followed by the URI-encoded group identity, keyed by the existing `PageMeta.kind ?? groupOf(path)` identity, whose heading uses the matching registry entry's current-locale `labels` value when the optional pair is present; if absent, the manifest's own name is shown unchanged, never the other locale; the stage navigator and document-kind labels follow the same rule (a stage uses its own `id` only when it has no display name or label); and whose links list only that group's live pages in code point order; the sidebar brand `madarch вики` shall link to Product overview; a document breadcrumb shall link its first `Продукт` segment to Product overview and its group segment to that group page, providing the in-app way back without a separate Back button; the document in the centre as the main element; and a place for a right context panel, closed by default and empty until content fills it. A focus mode shall hide both panels and bring them back, and on a narrow screen the navigation shall open from a menu without narrowing the document's column. Language selection shall live in a globe menu in the top bar; the globe button shall have a localized accessible name and tooltip, and the menu shall mark the current language as checked.

The sidebar carries an Architecture entry in the life-cycle order — after the decisions, before the research kinds — with the model's views' count; the entry stands even where the product holds no model. The shell shall fill the window at any window height: its sidebar and top bar stay while only the document work area scrolls. No tab strip or bottom status strip shall be rendered. A page whose answer walks shall hold the page the reader is looking at for about 300 ms, so an answer that arrives quickly never flickers; a wait longer than that hold shall be stated by a thin indeterminate strip along the top edge of the work area, the held page standing undimmed beneath it — the translucent page belongs to the offline state alone — and a cold open — no page yet — by one calm spinner in the centre of the work area. Neither mark shall draw grey skeleton bars or the word «Загрузка…» beside it. On a document page, the top bar shall not repeat that page's title; the page title belongs to the document content. The document surface shall be flush across the work area, from the sidebar edge to the window edge, with no inset page or raised frame. The chrome reads as the mockup lays it: the brand as the product's own mark, a product block naming the product with its "Product space" line and an initial square about 36 px, the product block has no disclosure chevron or switcher affordance, no trailing chevron on the product overview row, the sidebar's group heading in small muted uppercase, and a breadcrumb whose parent sits muted around a spaced slash without repeating the document title.

### Scenario: group-page-and-group-navigation
- Given: a served product whose pages carry more than one group identity, including two pages in one group
- When: the group heading in the sidebar or that group's breadcrumb segment is clicked
- Then: the app opens `/g/` followed by the URI-encoded group identity, uses the registry entry’s current-locale label as its heading, or its own name unchanged when the optional pair is absent, never the other locale, and lists only that group’s live pages as links in code point path order

### Scenario: brand-and-product-breadcrumb
- Given: a document page is open
- When: the sidebar brand `madarch вики` or the first breadcrumb segment `Продукт` is clicked
- Then: each opens Product overview at `/` with its overview heading

### Scenario: language-menu
- Given: the wiki is open with English chrome and the reader opens the globe menu
- When: the menu is shown and Russian is chosen
- Then: the menu marks English as checked before the choice, then the chrome changes to Russian and the saved preference is Russian
### Scenario: navigation-groups-and-marks
- Given: a served product whose `docs/` holds a vision, a requirement, a decision and a research note, opened at one of them
- When: its page is read in a browser
- Then: the left navigation lists all of them grouped by kind, the current page is marked visually and carries `aria-current`, and each other page opens with one click
### Scenario: focus-mode-hides-and-returns
- Given: a served product's page open
- When: focus mode is turned on and then off
- Then: with it on the navigation and the panel place are hidden and only the document shows; with it off both panels are back
### Scenario: phone-menu
- Given: the wiki open at 390 px
- When: the shell is read and the menu is opened
- Then: the navigation opens from a menu, and the text uses the full work area minus 20 px on each side without narrowing

### Scenario: flush-work-area-and-responsive-sidebar
- Given: the wiki open at a 1000x700 window and the reader exits focus mode
- When: the shell is read
- Then: the document and home surface is flush from the sidebar edge to the window edge, the sidebar is 240 px wide, and no inset or raised page frame remains
### Scenario: architecture-entry-in-the-sidebar
- Given: a served product's page open
- When: the sidebar is read
- Then: the Architecture entry stands between the decisions and the research kinds and opens the section's index; on a product with no model the entry is still there and the page says what is missing
### Scenario: window-height-shell
- Given: the wiki open in a tall window (1440x1400) and then scrolled
- When: the shell is read while the column scrolls
- Then: the sidebar and top bar stay fixed while only the document column scrolls, with no tab strip or bottom status strip

### Scenario: page-loading-rule
- Given: a page of the wiki standing, and a press that opens another address whose answer arrives after the hold, then the same press answered within it, and a cold open of a fresh window
- When: each of the three is read while its answer walks
- Then: for the first 300 ms of the first the page the reader left still stands, with no strip and no flicker; past the hold a 2 px indeterminate strip stands at the top edge of the work area and the held page stands undimmed under it; the second press replaces the page with no mark at all; the cold open shows one calm spinner in the centre of the work area; and none of them draws a grey skeleton bar or the word «Загрузка…»

### Scenario: no-dead-reader-chrome
- Given: a document page is open in the served wiki
- When: the reader inspects the shell and document
- Then: the tab strip and bottom status strip are absent, the top bar does not repeat the document heading, and the product block has no disclosure control
### Scenario: home-overview
- Given: a served product home read in a browser
- When: the home page is read
- Then: the home carries a lead, its documents grouped by kind with counts, links not underlined, each row icon and title on the navigation rhythm, and groups that share the document text measure with rounded hairline borders and no inner rules

## Requirement: reading-typography — Pages read on the shared design tokens
The app's styles shall take their values from one tokens module the editor of madarch-j0a reuses: font families, a type scale, spacing, colours, a light theme and a dark theme that follows the system setting. It shall ship the fonts it names — Inter for text and a monospace face — under the SIL Open Font Licence with Cyrillic, licences recorded beside the files, with a fallback stack for macOS, Linux and Windows. Document text and home groups shall share one fluid measure: 48 px inline padding on desktop, 32 px on tablet and 20 px on phone, with a 960 px maximum text width centered only when the work area has room. Its body line height shall be 1.4 to 1.6, its heading scale shall keep a steady vertical rhythm, its quotes, code blocks, lists and tables shall read comfortably, and no element shall overflow the text area. The column measure: the earlier research value (36em/62 chars; the mockup's 740px) is superseded by the owner's fluid-width direction of 2026-10-11 (note-width.md).

The document typography reads like the mockup: the body rides the mockup's 18 px, heading weights sit medium with the mockup's normal tracking, and the eyebrow and the lead sit as the mockup places them. The shared design tokens define calm, neutral surfaces, radii and three restrained shadow levels in both themes. The work area has no inset or raised page frame; home groups use the shared measure, rounded hairline borders and no inner rules. The shell uses tokens consistently, keeps hover and focus visible, and honors reduced motion.

A control that offers a closed set of choices shall stand in one row where the row holds its choices and in further rows where it does not, each row at the group's own control height: a page shall never widen for a control that can wrap, and no choice shall be drawn outside the reader's reach.

### Scenario: layered-surfaces-and-accessible-states
- Given: the wiki is shown in light or dark theme, including with reduced motion requested
- When: its navigation, document, cards, controls, code and menus are read or focused
- Then: their surfaces and radii follow the shared tokens, elevation stays restrained, hover and keyboard focus remain visible, and reduced motion disables transitions

### Scenario: fluid-column-and-leading
- Given: a fixture product whose page holds paragraphs, headings of every level, a list, a quote, a code block, a table and a long line
- When: its page and home are read at 1000x700, 1150x900, 1440x900 and 390x844
- Then: at 1000 and 1150 px the text fills the work area minus 48 px desktop padding; at tablet widths it uses 32 px padding; at 390 px it uses 20 px padding; at 1440 px it is capped at 960 px and centered. The browser walk records the exact text widths at 1000, 1150 and 1440 px; body line height stays 1.4 to 1.6, and no element overflows the text area.
### Scenario: dark-follows-system
- Given: the system set to dark mode
- When: a page of the wiki is opened
- Then: the page shows the dark theme without a switch inside the app
### Scenario: shipped-fonts-render
- Given: a page of the wiki on Linux, where no system font matches Inter
- When: the page's rendered text is inspected
- Then: the page's text renders in the shipped Inter and its code in the shipped monospace face, not in a fallback the system chose

### Scenario: control-wraps-instead-of-widening-the-page
- Given: a Russian wiki whose product settings page offers eleven reader roles in one control, in a 1425 px window
- When: that page is read, and again at 1150, 900 and 390 px
- Then: the control stands in as many rows as the width needs — two at 1425 px, six at 390 px — every segment keeps the group's control height, every role is readable without scrolling sideways, and the page's main element and its scrolling work area report the same scrolled and visible width

## Requirement: front-matter — A page shows the set's document it is, linked both ways, with the set's check on it
When a page's text carries the set's document form — the identity line, the
fields, the sections — or stands where one of the set's kinds lives, the
wiki shall read that form and show, on the page: its kind, named in the
reader's language; a calm block of the form's fields beside the identity
ones (the id, the status the set computes from the document's own text, the
dates and the people a kind carries); the pages it grew from, resolved from
the form's link fields; and a "Linked from" section naming every document
of the product whose link fields, ids or wiki addresses reach this page —
link fields first. A page the set names not at all shall keep the plain
page behaviour, and no kind shall be invented for it. The lines the
fields block is read from shall not stand in the body again beneath the
title: where the block shows a field, its raw `Name: value` line is out of
the served body, and the file's line numbers stay true.
The set's product check shall run over the product's folder once per
product revision while the wiki serves — a revision that asked once shall
not run it again until the pages change — and each finding that names this
page's file shall show on the page with the rule, the file's path within
the product, the line and the words. A page the check says nothing about
shall show nothing, and where the check cannot run at all the page shall
say so, naming the script and the cause, instead of passing the product as
checked.

The navigation shall group the product's documents by the set's kinds in
the set's life-cycle order — the chain vision, source, hypothesis, user
story, use case, product requirement, open question, prototype, result,
with the planning documents after the vision, the design-side records
between the product requirements and the questions, and the practices last,
active first and retired apart — and a group of no set kind shall keep its
place after them.

### Scenario: a-requirement-shows-its-chain
- Given: the fixture product whose product requirement serves a use case and a user story
- When: the requirement's page is read
- Then: the page names its kind, carries the form's fields in its header block, and the "Grew from" row opens the use case and the story pages

### Scenario: backlinks-across-kinds
- Given: the fixture product whose source is cited by the hypothesis, the story, the use case, the requirements and the vision
- When: the source's page is read
- Then: the "Linked from" section names every one of them, whatever their kinds

### Scenario: findings-on-the-failing-page
- Given: the fixture product whose `docs/requirements/FR-999-a-failing-example.md` fails the set's check
- When: its page is read
- Then: the page carries the findings block, each finding naming the rule, the file's path, the line and the words, and no other page carries a findings block

### Scenario: check-runs-once-per-revision
- Given: a served fixture product and a way to count the check's runs
- When: three pages are asked for with no change between them, then a file is saved and a page is asked again
- Then: the check ran once for the three asks and once again after the save

### Scenario: sidebar-groups-in-life-cycle-order
- Given: the fixture product holding documents of every kind, active and retired practices included
- When: the navigation is read
- Then: the groups stand in the set's life-cycle order — vision through results, practices active before retired — and pages of no set kind group after them

### Scenario: plain-page-stays-plain
- Given: a page of no set kind (no identity line, no kind's place)
- When: its page is read
- Then: the page shows no kind, no fields and no findings, as before this requirement

### Scenario: fields-show-once
- Given: a set-form page whose fields block carries a field
- When: the page is read
- Then: the block names the field once, the body holds no line of it beneath the title, and the file's line numbers match what the page names

## Requirement: architecture — The model's views and elements are the Architecture section
When a product's wiki is served, it shall have an Architecture section — the
Design stage's part of the life cycle — computed from the product's model:
the product's own model files (`model/` of the product repository) merged
with each declared code repository's own `madarch/` model under `repos/`, in
the manifest's repository order, the product's files first. The section
shall have an index page listing the model's views and elements; one page
per view with its diagram drawn in the browser — the shared renderer's
Mermaid source drawn client-side, and the LikeC4 webcomponent of the same
view beside it — with the view's relation table, the view one level up and
the drill-down to the views it opens; and one page per model element with
its kind, technology, parent, its interfaces, its incoming and outgoing
relations, and the pages whose text names it. A document page shall link the
first standalone, word-bounded mention of an element's id (the backlinks'
conservative rule) to the element's page. A declared repository with no
checkout under `repos/` shall be named as a note beside the model, never
omitted silently. When the model does not compile, the section's pages shall
show the compiler's own errors, each naming its file, line and path, and
every other page of the wiki shall keep working. The diagrams shall follow
the reader's colour scheme, and every app-owned string of the section shall
use the selected catalogue.

### Scenario: views-and-elements
- Given: a served product whose `model/` holds a landscape, an overview and a flow view
- When: the Architecture section is opened
- Then: the index lists the three views and every element, and each view's page draws its diagram and links up and drill-down
### Scenario: element-page-relations
- Given: a model where `library` syncs through `sync-engine`
- When: the page of `sync-engine` is opened
- Then: it shows `library` as its incoming other end with the relation's name and interface, and the pages that name it
### Scenario: document-links-to-element
- Given: a document page whose text names `sync-engine`
- When: the document page is read
- Then: the first standalone mention of the id is a link to `/p/madarch/element/sync-engine`, and mentions inside code spans, fences and link targets are not wrapped
### Scenario: merge-with-repository-model
- Given: a product whose manifest declares a repository checked out under `repos/alpha` with a `madarch/` model
- When: the Architecture section is computed
- Then: the elements and relations of both models are shown as one model, and a duplicate id across the two is a compile error naming both files
### Scenario: missing-checkout-is-a-note
- Given: a product whose manifest declares a repository that is not checked out under `repos/`
- When: the Architecture section is computed
- Then: the model is shown from what is on disk, and the section names the missing checkout with its path
### Scenario: compile-errors-do-not-blank-the-wiki
- Given: a served product whose model file declares a kind that does not exist
- When: the Architecture page is opened, and any document page with it
- Then: the Architecture page lists the error with the file's path, the line number and the offending value's path, and the document pages render as usual

## Requirement: repositories — The manifest's code repositories in the wiki
When the product's manifest declares code repositories (`workspace.yaml`, the
`repos` list), the wiki shall show them in a repositories section at its own
address `/r`, reached from a sidebar entry that carries the section's label
and the count of the declared repositories, and the sidebar shall hold no
repositories entry and no `/r` route when the manifest declares none — no
empty stub, no dead link. Every declared repository shall have one row naming
its name, its url and its branch when the manifest declares one, and the
state of its checkout under the product's `repos/` folder: `checked out`
when `repos/NAME` is a folder holding a git repository of its own, `not
checked out` when nothing stands there, and `unreadable` — with the cause
named — when the name is taken by something else, a symlink, a folder with
no repository of its own, a HEAD git cannot show, or bytes that cannot be
read. A checkout's last commit shall be shown as its short sha, its subject
and its age, read by read-only git at the checkout at ask time, and the age
through the same relative-time machinery the pages' change times use. When a
checked-out checkout's root holds a README (any case), its bytes shall be
rendered as markdown through the same pipeline the pages use; when there is
none, the row shall say so quietly. The section's strings shall follow the
wiki's own language the way the chrome's do, counts through `Intl`, and the
git calls the section makes shall write nothing and never reach past the
checkout's own repository.

### Scenario: declared-and-not-checked-out
- Given: a product whose manifest declares `core` (no branch) and `web` (branch `main`), with nothing under its `repos/`
- When: its wiki's repositories section is read
- Then: it shows `core` with its url as not checked out and `web` with its url and `branch: main` as not checked out, the sidebar entry names the section with the count 2, and the row states read in Russian as «Не склонирован» when the chrome is Russian
### Scenario: checked-out-with-readme-and-head
- Given: a product whose `repos/core` holds a git repository of its own with one commit "Make the core" and a `README.md`
- When: its wiki's repositories section is read
- Then: `core` reads checked out, the row carries the commit's short sha, its subject and its age, and the README renders as markdown under the row
### Scenario: no-repos-declared
- Given: a product whose manifest holds no `repos` item
- When: its wiki is read
- Then: no repositories entry stands in the sidebar, `/r` answers the home's content, and no repositories section is shown anywhere
### Scenario: unreadable-checkout
- Given: a product whose manifest declares `broken` while `repos/broken` is a plain folder with no git repository of its own
- When: its wiki's repositories section is read
- Then: `broken` reads unreadable with the path named, and the section itself still answers
### Scenario: served-read-only
- Given: a served product whose `repos/core` is a checked-out repository
- When: its repositories section is read
- Then: the checkout's files and git status are unchanged, and a second commit inside the checkout is what the next ask reports

## Requirement: stages — The manifest owns the stage list and expectations
A product registry supplies the stage list, order, names and the records
expected at each stage. A product without a registry has no stage list. The
wiki may show tracker task groups only on a stage whose manifest expectations
include them; it does not infer expected records from stage names.

The product skill set computes completeness against the manifest once and
commits its result as `docs/completeness.json`. The result is the product's
truth at the source revision it names. It carries the published contract
version, computation date, source product revision and findings. Madarch
validates and renders those findings and the localized “as of” date only. It
never recomputes completeness or warns based on current documents. When the
snapshot is absent, the wiki shows no completeness findings.

The stage pages may show documents and mechanism-owned material they read,
but missing records are never inferred from those files. The stage page's
findings are only the snapshot's supplied messages. A stage's expected record
names live once in the registry and are not duplicated in engine code.

### Scenario: manifest-stages-and-expectations
- Given: a product registry with a custom ordered stage list and one stage whose `expected` list includes `interview` and `task`
- When: the registry and stage index are read
- Then: the wiki uses only the declared stage order and exposes the stage's expected records from the registry

### Scenario: supplied-snapshot-is-rendered
- Given: a committed snapshot with a source revision, a computation date and a finding for a manifest stage
- When: that stage page is read in English or Russian
- Then: it renders the supplied finding and localized as-of date, without inspecting current documents to change the finding

### Scenario: no-snapshot-no-findings
- Given: a product with a registry but no completeness snapshot
- When: its stage page is read
- Then: it shows no completeness finding or snapshot date

### Scenario: no-registry-no-stages
- Given: a product without a kinds registry
- When: the life-cycle navigation is read
- Then: it shows no built-in stage list

## Requirement: questions-and-overview — Product declarations supply reader forms
A kind may declare a question form in `docs/kinds.yaml`, including its
identity prefix, title separator, field names, section names and the text that
marks a not-applicable answer. Only documents of that declared kind feed the
questions view.

The product registry may also declare an optional `overview` object with
optional source mappings for `audience`, `problem`, `outcome`,
`currentMilestone`, `milestoneState` and `nextStep`. Each mapping shall name a
product-relative Markdown `document` and an exact `section`. The selected
section supplies its first non-empty paragraph as the value for its declared
semantic field; the `currentMilestone` mapping supplies the milestone title.
The paths, sections and semantic roles are product data. An absent mapping
leaves that value absent. Engine code shall not infer document paths, headings,
milestone state or workflow, or fall back to another source. Configured unsafe
or unserved page sources shall be reported in `overview.errors` rather than
silently replaced. A source path is returned as a milestone link only when it
names a page the wiki serves. When both
are present, the legacy top-level `Product.audience` shall match
`overview.audience`. The Open questions sidebar entry is not built into the
engine.

### Scenario: manifest-question-form
- Given: a registry that declares a question kind with non-default prefix, fields and section names
- When: question documents of that kind are read
- Then: the wiki parses only the declared form and renders the configured field labels

### Scenario: manifest-audience-source
- Given: a registry that names a document and section for the overview audience
- When: the product overview is read
- Then: it reads that section's first paragraph and no other document or section

### Scenario: manifest-overview-field-sources
- Given: a registry with separate document-and-section mappings for all overview fields
- When: the normalized overview is produced
- Then: each value comes only from its mapped section, an undeclared source remains absent, and no engine default or alternate source is used

### Scenario: invalid-overview-source
- Given: a configured overview source that is unsafe or cannot be resolved
- When: the normalized overview is produced
- Then: the source error is reported explicitly and no other document or section is used as a fallback

## Requirement: live — A page follows its file as it is saved
When a page is asked for, its text shall be read from the product's working
tree then, never from a copy kept from an earlier read. When a file of the
wiki is created, changed or removed while the wiki is open, every open page
shall show what the working tree holds within two seconds, with the server
still running and without the reader reloading the page. The same pages shall
give the same revision, so an unchanged wiki is never shown as changed. The
revision shall cover the model's sources too — the product's `model/` and
every declared repository's `madarch/` — so a saved model file is a wiki
change: the stream reports it and the Architecture section is asked again.

The server watches the product working tree and answers one Server-Sent Events stream (one long-lived request per open wiki, debounced as a tree change arrives); an open page refetches what it shows when its stream carries an event, and reconnects with backoff when the stream drops. A loaded tab the reader leaves alone makes no per-second requests beyond its open stream. The app shows the stream's actual state on its own (Live when open, Reconnecting while it is not); no save events outside the product's own files are claimed.

### Scenario: saved-model-becomes-a-change
- Given: a served product whose model compiles, open in a browser at the Architecture section
- When: a model file is saved with a new element
- Then: the section shows the new element within two seconds, without a reload, and an unchanged model never changes the revision
### Scenario: saved-file-becomes-a-page
- Given: a served draft with no pages, open in a browser
- When: `docs/vision.md` is written in the product root
- Then: the vision page's title appears in the open home page within two seconds, without a reload and with the server still running
### Scenario: open-page-follows-its-file
- Given: a served draft whose page `/p/docs/vision.md` holds `# Vision`, open in a browser
- When: the file is saved with `# Vision` and the sentence `What it is for.` below it
- Then: the open page shows the new text within two seconds, without a reload
### Scenario: no-cache
- Given: a served draft
- When: one page is asked for before and after its file is saved
- Then: the two answers differ, the second holding the new bytes
### Scenario: idle-tab
- Given: the wiki open in a loaded tab the reader leaves alone for a minute
- When: the open page's requests are read for that minute
- Then: no per-second requests go out after the load beyond the one open stream

## Requirement: serve — A local madarch serves the wiki and opens it
When a local madarch is given a product folder, it shall serve that product's
wiki at its address and print the address; `madarch new` shall create the
draft and serve its wiki in one command, and `madarch serve` shall serve the
product of the current folder when it is given none. `madarch serve` shall
also serve an existing directory with no `workspace.yaml` as a temporary,
read-only empty home so its reader can see the getting-started guide. The
folder's name supplies only the temporary display name; no manifest, product
id or sample document is written or treated as manifest data. A directory
that does not exist, a manifest that cannot be read, or a manifest that does
not parse remains refused with its cause. Manifest reading and lifecycle
commands remain strict. `madarch new` shall open the address in the browser the
machine uses; where no browser can be opened, it shall say so and print the
address without failing. The server shall serve the app's built files and
answer the wiki's pages; a request it cannot answer shall be refused with a
message naming what was asked for, and no document's content shall be logged.





### Scenario: new-opens-the-wiki
- Given: `MADARCH_HOME` names a scratch folder and the machine's browser opener is recorded
- When: `madarch new` is run
- Then: the command prints the address, opens that address in the browser, and the address answers the draft's home page while the command runs
### Scenario: serve-an-existing-product
- Given: a draft created earlier and no server running
- When: `madarch serve` is run in the product's root
- Then: the same wiki answers at the address it prints

### Scenario: serve-empty-folder-without-manifest
- Given: an existing empty directory with no `workspace.yaml` and no server running
- When: `madarch serve` is run in that directory
- Then: the command prints an address, the home page answers with the localized getting-started guide, and the directory is unchanged — no manifest or product data is written

### Scenario: invalid-manifest-still-refused
- Given: an existing directory whose `workspace.yaml` is unreadable or malformed
- When: `madarch serve` is run in that directory
- Then: it remains refused with the manifest's file, line and cause; the no-manifest fallback does not mask it

### Scenario: unknown-page
- Given: a served draft
- When: a page of a path the product does not hold, and a path outside its `docs/`, are asked for
- Then: each is refused, naming the path and that the wiki does not hold it

## Requirement: app — The wiki is madarch's own app, served from madarch's build
When a product's wiki is served, its pages shall be shown by madarch's own app:
the static files madarch's build produces from `wiki/app` in the madarch
checkout (decision 0018). When those files are absent, the command shall
build them once from that folder, saying so before it starts, and then serve
them; while they are there it shall not build again. If the build fails, the
command shall stop with exit 2 and print what the builder said.




### Scenario: built-on-first-use
- Given: a madarch checkout whose app has never been built
- When: a product's wiki is served
- Then: the app is built once, the command says so, and the wiki is served; serving a second time builds nothing
### Scenario: build-fails
- Given: an app folder whose build fails
- When: a product's wiki is served
- Then: the command exits 2 printing what the builder said, and serves nothing

## Requirement: result — Served, opened or refused, and why
When a product's wiki is served, the command shall serve until it is stopped.
An existing directory without a `workspace.yaml` is the one exception to the
manifest requirement: it serves an empty home with the getting-started guide.
It shall exit 2 when its input cannot be read — an argument it does not know,
a path that is not an existing directory, a manifest entry that cannot be
read, an invalid manifest, an address already taken, or an app that cannot be
built — naming what is wrong; and 1 when a step it takes fails. Serving shall
change neither the product's files nor its repository.






### Scenario: no-product
- Given: a path that does not exist or does not name a directory
- When: `madarch serve --product` naming that path is run
- Then: it exits 2 naming the path and refusing to serve it

### Scenario: present-manifest-refused
- Given: an existing directory whose `workspace.yaml` entry is present but unreadable or invalid
- When: `madarch serve --product` naming that directory is run
- Then: it exits 2 naming the manifest and its cause rather than using the no-manifest fallback
### Scenario: address-taken
- Given: a server already answering on the default port
- When: another product's wiki is served on it
- Then: it exits 2 naming the address and the option that moves it
### Scenario: serves-read-only
- Given: a served draft with its files and its git status recorded
- When: its home page and one page are opened
- Then: the product's files and its git status are unchanged
### Scenario: only-docs-and-readme-are-pages
- Given: a product whose root holds `.beads/issues.jsonl`, `skills/own.md`, `docs/vision.md` and `README.md`
- When: its wiki is listed
- Then: the pages are `README.md` and `docs/vision.md`, and neither the tracker nor `skills/own.md` is a page or is read

## Requirement: internationalization — The wiki app speaks English and Russian
The product wiki's app shall provide its chrome in English and Russian through
message catalogues with the same keys. A language control in the shell shall
switch languages, expose its selected state to assistive technology, and retain
the reader's choice in local storage. Before the reader chooses, the app shall
select Russian for a browser language beginning `ru` (case-insensitive), and
English for every other or missing browser language. Changing the chrome shall
never translate product document content.

Every app-owned visible string shall use the selected catalogue, including the
sidebar, top bar, document tab, document-kind eyebrow, home overview, status,
loading and error states, tooltips and accessible labels. Counts and relative
file-change times shall follow the selected language through `Intl.PluralRules`
and `Intl.RelativeTimeFormat`. The document's changed-time label shall use the
file's real modification time, never placeholder content. A line with an absent
value to name — a facet's group whose value the graph does not hold — shall say
so in the reader's language through the catalogue, never stand empty beside its
count.

Kind, group and stage names that come from the product registry are displayed using that entry's label for the selected locale when its optional paired labels are present. When the pair is absent, the wiki displays the manifest's own name unchanged (or a stage's own id when it has no name); it never substitutes the other locale. These registry labels do not translate the product's authored document content.

### Scenario: registry-labels-follow-the-selected-locale
- Given: a contract-v1 registry with paired English and Russian labels for kinds and stages, and a legacy registry whose entries have no labels
- When: each product is read in English and Russian
- Then: the labeled entries use the selected locale; the legacy entries use their own manifest name unchanged (or a stage id if no name exists); no entry falls back to the other locale, and product document content stays as authored

### Scenario: browser-language-default
- Given: the wiki is opened with no saved choice in a browser whose language is `ru-RU`, and then in one whose language is `en-US`
- When: each wiki shell first renders
- Then: the first shell is Russian and the second is English
### Scenario: language-choice-persists
- Given: the wiki is open in English
- When: the reader selects Russian and reloads the wiki
- Then: the chrome is Russian after the reload, the control names Russian as selected, and product document text stays unchanged
### Scenario: russian-counts
- Given: the shell is Russian
- When: a page has 1, 2 or 5 words
- Then: its status line uses `1 слово`, `2 слова` or `5 слов` respectively
### Scenario: localized-date
- Given: a page file has a recorded modification time
- When: the page is read in English or Russian
- Then: its eyebrow reports the real relative modification time in the selected language
### Scenario: catalogue-key-parity
- Given: the English and Russian JSON catalogues
- When: their message keys are compared
- Then: each key exists in both catalogues

### Scenario: an-empty-value-says-so
- Given: a Russian wiki and then an English one, whose records table groups a facet by a field the graph holds no value for, with 1 380 such records
- When: the facet line is read
- Then: the group states that the value is not stated in the reader's language — «значение не указано (1 380)» and «value not stated (1,380)» — instead of printing only its count, and a press of it still narrows the table by the absent value

## Requirement: describe-guide — The engineer's guide carries the describing step
The engineer's guide to starting a product from the repositories they
already have (`docs/guides/start-a-product.md`) shall carry the describing
step: after `madarch repo add` connects a repository, the engineer asks the
agent running in the product folder to describe it; the guide shall say
what the agent then writes — the repository's intended model with its
evidence into the repository's own `madarch/` folder, the architecture page
under `docs/repositories/name/`, the capabilities found in the code as
requirements and use cases marked derived from code, the decisions found in
the code or its ADRs — that a repository holding uncommitted changes is
described only after they are committed, that everything is a page of the
wiki the moment it is saved, and how to describe every connected
repository at once. The guide's other sections and their commands stay as
they are.

### Scenario: guide-carries-the-step
- Given: the guide at the change's revision
- When: its sections are read
- Then: a section after the agent-work section says to describe each repository after `madarch repo add`, names the four artifacts and the committed-checkout rule, and changes none of the guide's commands

### Scenario: described-pages-appear-live
- Given: a served fixture product whose repository has been described by the skill, its wiki open
- When: one of the description's pages is saved again
- Then: the open page shows the new text within two seconds, without a reload, and the page is in the navigation's groups


## Requirement: empty-home-guidance — The empty home offers the demo command in the reader's language
When the wiki shows its getting-started guidance for a product with no pages, with or without a product manifest, it shall offer `madarch demo` as the one-command way to open the Madarch product wiki. The offer shall be written in the selected chrome language, English or Russian, and shall not ask the reader to clone and serve the product manually.

### Scenario: empty-home-demo-english
- Given: the reader selected English and the served product has no pages, with or without a product manifest
- When: the home page's getting-started guidance is read
- Then: it offers `madarch demo` and does not show manual clone-and-serve instructions

### Scenario: empty-home-demo-russian
- Given: the reader selected Russian and the served product has no pages, with or without a product manifest
- When: the home page's getting-started guidance is read
- Then: it offers `madarch demo` in Russian and does not show manual clone-and-serve instructions

## Requirement: discussions — A reader can comment on a selection and follow its discussion
On a document page, selecting text offers a comment action. The app maps the rendered selection to a source range using parser position data; a selection crossing an inline construct boundary expands to whole words and elements so the markers never break Markdown. Saving creates a discussion message under `comments/{thread ULID}/{message ULID}.md` and wraps the selected source range in matching hidden v1 markers. The page shows the message card in the right margin level with the marked text, and hover links the card and text in both directions. Reload shows the saved message and highlight. Later interactions provide replies, resolution (resolved threads hidden by default and showable), a page-level thread, and a narrow-screen discussions panel. Both markers absent means the selection is lost and the thread is shown with its saved quote; one-sided or mismatched markers are refused with source file and line, and the reader can restore the range by its saved quote or place it again.

### Scenario: selected-comment-round-trip
- Given: a served fixture product and a selectable sentence in a document
- When: the reader selects the sentence, writes a message and saves, then reloads the page
- Then: a comment card appears in the margin beside the highlighted source range and is still there after reload

### Scenario: marker-safe-inline-selection
- Given: a selection crossing an inline Markdown construct
- When: the comment is saved
- Then: marker insertion expands to valid whole words/elements and the document still renders correctly

### Scenario: lost-anchor-and-invalid-pair
- Given: both markers for a selection were removed, or only one remains
- When: the wiki reads the discussion
- Then: both absent is shown as a lost anchor with its quote; a one-sided or mismatched pair is refused with source path and line

### Scenario: discussion-actions-and-narrow-screen
- Given: a document with open and resolved threads
- When: the reader replies, resolves, reveals resolved threads or views the page at a narrow width
- Then: each action persists after reload, resolved threads are hidden by default, and discussions are available in a panel

## Requirement: acp-agent — madarch drives an agent over the Agent Client Protocol
When madarch runs an agent unit of the fill (decision 0026), it shall start the
agent as a child process and speak the Agent Client Protocol to it over the
process's standard input and output, using the protocol's version 1: one
`initialize` request per process, carrying the protocol version madarch speaks
and the capabilities it offers — no file system, no terminal — and, per unit,
one `session/new` request carrying the unit's working folder and the MCP
servers the unit reads and writes through. It shall send one `session/prompt`
per turn with the unit's prompt as text content, deliver each `session/update`
the agent streams to the reader in the order it arrives, and end the turn with
the agent's stop reason. A turn shall be cancellable: madarch sends
`session/cancel`, answers any permission request pending at that moment as
cancelled, and reads the turn's end as cancelled whether the agent answers with
the `cancelled` stop reason or with the protocol's request-cancelled error.
Every request an agent makes of madarch shall be answered: a permission request
as cancelled, and a file system call as an error naming the method and saying
that code is read through the session's MCP server, since an agent's own file
tools are off. A failure shall name the ACP method in flight, the agent's id,
the program resolved to its full path, the folder it ran in and the end of what
it wrote on standard error; a program the system refuses to run shall be named
with the reason it gave. Closing the connection shall end the agent and the
helper processes it started, and shall not wait for a helper that holds the
connection's pipes; a turn in flight at that moment shall end as cancelled.

For each session, madarch shall report the input and output tokens the agent
reported, or say that token usage was not reported: it keeps the agent's latest
report as the session's figure and never adds reports together. The token
figures sit in a field the protocol's published v1 schema does not carry — the
official library's generated schema has it, marked unstable — so an agent that
conforms to v1 may never report them, and the session then reads "not
reported". The context window an agent reports through `usage_update` is a
stable part of the schema, and the unit's limits are read from it; madarch keeps
it beside the session's figures. An update kind madarch does not name shall be
kept as it arrived rather than dropped, and an update outside the protocol's
schema shall not end the turn.

A probe shall report, for a machine, which of the agents the fill considers
connect over ACP: for each, whether an adapter is installed, and for one that
is, the protocol version and agent identity its `initialize` answer carried; for
one that is not, the command that installs it and the size of what that
installs, or — for an agent that carries ACP in its own program — that program.
The probe shall send no prompt and install nothing. `madarch fill --probe-acp`
shall print that report, one block per agent, and with `--json` the same facts
as one JSON object.

A page that offers an agent shall say whether its authorization is configured on this machine in the reader's language, and
shall show the reference the answer rests on — the sign-in file, the environment variable or the helper's name — never the
value of a key or the content of a file. An authorization madarch cannot determine shall be said in the page's own
sentence, without the probe's English explanation of the adapter standing in the reader's line.
### Scenario: acp-session-and-updates
- Given: a fake ACP agent on this machine that answers `initialize` and `session/new`, and a unit whose MCP server is given
- When: madarch connects to it and sends one prompt
- Then: the agent was sent protocol version 1 with no file system or terminal capability, a session was created with the unit's MCP server, the session's prompt arrived as one text block, and the messages, thoughts, tool calls and context usage the agent streamed arrive in order, ending the turn with the agent's stop reason

### Scenario: acp-token-accounting
- Given: one fake agent that reports tokens each turn and one that reports none
- When: a prompt turn ends in each session
- Then: the first session reports the input and output tokens its agent gave last, the second says token usage was not reported, and neither is invented

### Scenario: acp-cancel
- Given: a fake agent holding a turn open until it is cancelled
- When: madarch cancels the turn
- Then: the turn ends as cancelled, whether the agent answers with the cancelled stop reason or with the protocol's request-cancelled error

### Scenario: acp-close
- Given: a fake agent that starts a helper process holding the connection's pipes and then holds a turn open
- When: madarch closes the connection while that turn is in flight
- Then: the turn ends as cancelled within the client's kill grace, and both the agent and its helper are gone

### Scenario: acp-no-file-system
- Given: a fake agent that asks the client to read text from a file, and one that asks for permission
- When: the turn runs
- Then: the file call receives an error naming the method and the permission request is answered cancelled, and the turn still ends

### Scenario: acp-probe
- Given: a machine on which one agent's ACP adapter is installed and another's is not
- When: the probe runs
- Then: the installed adapter is reported connected with the protocol version and agent identity its `initialize` answer carried, the missing one is reported with the command that installs it and that command's unpacked size, and no prompt was sent to either

### Scenario: authorization-in-the-reader-s-words
- Given: an agent whose sign-in file is there, an agent whose sign-in is missing, and an agent whose store madarch does not know
- When: the preparation panel and the settings page are read in a Russian wiki
- Then: each states its state in Russian, the first two show the file or variable that answered, and the third shows no English sentence of the probe


## Requirement: catalog — The starter set holds the whole entity catalog, and a check validates it
The starter set `madarch new` writes shall hold the product's whole entity
catalog in `madarch/kinds.yaml`: two levels, an area and a subgroup of at most
about twelve kinds, and for every kind of the product's life cycle its concept
id, its definition, the sources it was taken from as addresses a person can
read, the ways it can be acquired (an extractor's mark, a document, a
conversation, an agent from the graph, a live system, or not implemented), its
implementation status, the relation constraints it may carry and its template
policy. The manifest declares the catalog's schema — the bound of a subgroup,
the origin marks, the statuses, the template policies, the values that are
attributes and the relation names — and the engine holds no area, kind or id
of its own. Every area and subgroup also declares a short label for the
navigation in both interface languages, one or two words that fit the sidebar's
column, beside its full name, which a page and the catalogue keep.

One concept has one kind: a concept two areas share stands in one subgroup and
the other refers to it, and distinct senses stay distinct. A value such as a
version, a coverage, an RTO, a sunset date or an error budget is an attribute of
a kind, not a kind. Relation names are the standards' own where they exist,
and a relation reads in the standard's direction; the mapping that ties the
extractors' vocabulary to the catalog says which way each extractor's edge runs.

A mechanical check, run by `bun run check` over the starter set and by the
wiki's own read of a product's manifest, shall refuse a kind that leaves a
field out, a subgroup above its bound, two kinds for one concept id, a value
the catalog marks as an attribute declared as a kind, an area, a subgroup or an
origin mark the manifest does not declare, and a group without a short label or
one longer than the sidebar holds. Every refusal shall name the file, the line
and the kind (or the group), and one defect shall be one finding: the reader
that owns a defect reports it, and the others do not repeat it.

A kind whose template policy is `none` is catalogue data only: the wiki shows
no page and no template for it, and the kinds the wiki shows today are shown
as they were.

### Scenario: starter-set-catalog
- Given: a product made by `madarch new`
- When: its `madarch/kinds.yaml` is read
- Then: every area and subgroup of the catalog is declared with its full name and its short navigation label, and every kind holds its id, definition, sources, acquisition, status, relation constraints and template policy

### Scenario: catalog-refusals
- Given: a starter manifest with a kind that leaves its status out, a subgroup holding thirteen kinds, two kinds of one concept id, a kind whose id is an attribute, a kind whose group, area or origin mark the manifest does not declare, and a group whose short label is missing or too long
- When: the catalog is checked
- Then: each is refused with the file, the line and the kind (or the group), and the check exits 1

### Scenario: catalogue-only-kind
- Given: a kind the catalog declares with the template policy `none`
- When: the product's wiki is served
- Then: the kind is in the catalog and shows no page, and no template is written for it

## Requirement: extractor-mapping — The extractors' vocabulary is tied to the catalog, and an unmapped key is refused
The starter set `madarch new` writes shall hold a versioned mapping of the
extractors' vocabulary to the catalog: every node kind and relation type the
extractors emit, tied to a catalog kind or to one of the catalog's relation
names, or declared internal to extraction with the reason. A tied relation also
says which way it runs — `same` as the catalog's relation, or `inverse` when the
extractor reads the edge the other way round. The emitted keys are read from the
extractors' own declarations, and a record's kind and an edge's type are the
union of those declarations, so an extractor that emits a key its declaration
does not hold fails the type check at the emission site; no list in the check
names a kind.

A mechanical check, run by `bun run check` over the starter set and by the
wiki's own read of a product's manifest, shall refuse an emitted key with no
row, a row that ties a key to a kind or a relation the catalog does not hold, a
row for a key no extractor emits, a tied relation without a direction or with
one the vocabulary does not know, and a row that is neither a tie nor an
internal declaration with its reason. Every refusal shall name both the
extractor's key and the catalog name it was tied to, with the file and the
line. The starter set passes it, and `bun run check` fails when the manifest has
no `mapping:` at all. A product that removes a kind changes what it shows and
walks, never what extraction keeps: the mapping keeps the extractor's key tied
to what the product declares.

### Scenario: mapping-ties-extractors
- Given: a product made by `madarch new`
- When: its `madarch/kinds.yaml` is read
- Then: its `mapping:` names a version and holds a row for every kind and relation the extractors declare, each tied to the catalog (a relation with its direction) or internal with a reason

### Scenario: mapping-refusals
- Given: a starter manifest with a row removed, a row tied to a kind the catalog does not hold, a row tied to a relation the catalog does not hold, a tied relation without a direction, and a row for a key no extractor emits
- When: the mapping is checked
- Then: each is refused with both names, the file and the line, and the check exits 1; a manifest with no `mapping:` fails as well

### Scenario: mapping-notices-new-keys
- Given: an extractor whose code emits a kind its vocabulary declaration does not hold
- When: the code is type-checked, or the mapping is checked against an emitted vocabulary holding it
- Then: the emission site fails the type check, and the key is refused as emitted and unmapped — no list in the check was edited

## Requirement: pov — Ten roles lead the catalog's areas or subgroups, and an area no role leads is refused
The starter set `madarch new` writes shall declare the ten reader roles — product,
analyst, architect, developer, operations, tester, designer, security engineer,
platform/DevOps and product lead — each with the areas or subgroups of the
catalog it leads and the blocks of a page it opens. Every area shall be led by
at least one role, whether the role names the area or one of its subgroups. A
role is the product's data: the engine keeps no list of roles, the settings the
reader changes accept the roles the product declares (with "everything" for all
of them at once), and the role card and the menu offer those roles. The six
roles a product had keep their meaning: the blocks they open and the groups
they lead are unchanged.

The starter set opens, by default, the areas that hold the product's own
knowledge — strategy, requirements, research and development and documentation —
and places the product's areas before the code's, so a person opening the wiki
reads that knowledge at once.

A mechanical check, run by `bun run check` over the starter set and by the
wiki's own read of a product's manifest, shall refuse a role that names an area
or a subgroup the manifest does not declare, and an area no role leads. Every
refusal shall name the file, the line and the role (or, for an unled area, the
area and the roles that exist). The starter set passes it.

### Scenario: ten-roles-lead
- Given: a product made by `madarch new`
- When: its `madarch/kinds.yaml` is read
- Then: its `roles:` declares the ten roles, each `lead` names declared areas or subgroups, and every area of the catalog is led by at least one role

### Scenario: pov-refusals
- Given: a starter manifest with a role that leads an area nobody declares, and a catalog area no role leads
- When: the POV is checked
- Then: each is refused with the file, the line and the role (or the area and the roles), and the check exits 1

### Scenario: pov-is-data
- Given: a product whose manifest declares a role the engine has no constant for
- When: the reader opens the role card or asks the settings
- Then: the role is offered and can be kept, and a role the product does not declare is refused

## Requirement: entity-catalogue — The entity catalogue filters the kinds already read, and its filters are the page's state

The entity catalogue at `/p/catalogue` shall read every kind the product declares through its own index and filter those
kinds in the page, and a press of its search, of an area, of the product filter, of the fill filter or of «только с
записями» shall not read the graph again nor rebuild the page: the rows the filters leave, the counters of the areas and
the focus a reader holds in the search box shall answer letter by letter.

The filter slice — the search, the chosen area, the two filters, the records switch, the selection mode and the kinds it
names — shall be the page's own state and shall stand in the address beside the parameters the address already carries, so
a reload and a Back return to the same filters. A press of the slice shall write that address over the one the page stands
at, keeping its path — the old `/p/fill` entry point as readily as `/p/catalogue` — and every parameter the slice does not
own, a reader's `lang` and `role` among them; and a change to the slice alone shall move neither the route the frame
composes nor the tab the page stands in: the tab keeps the name its page gave it, and no other tab of the window comes
forward.

A press that moves the address without moving the route — the navigation's own catalogue link, a Back, a forward — shall
be followed by the page's slice without a read of the graph, and the navigation's link shall still return the reader to the
whole catalogue.

### Scenario: filter-never-reads-the-page
- Given: the catalogue page of a product, its areas collapsed and the GraphQL operations it read kept
- When: the reader types a word into the search letter by letter and chooses an area
- Then: every press writes the address, the rows and the counters answer the filters, the search box keeps the focus, the table stands as the same element, and no further GraphQL operation is sent

### Scenario: slice-stands-beside-the-address
- Given: the catalogue opened at `/p/catalogue?lang=ru` and again at the old `/p/fill`
- When: the reader types a word into the search
- Then: the address keeps `lang=ru` and keeps the `/p/fill` path, the slice joins it, and neither the tab's name nor the tab in front changes

### Scenario: navigation-and-back-follow-the-address
- Given: the catalogue with a word in its search
- When: the navigation's catalogue link is pressed, then Back, then forward
- Then: each step states the slice its address holds without a read of the page, the link returns the whole catalogue, Back returns the word and forward clears it again

## Requirement: presentation — A kind's declaration chooses its card and its history page

When a page shows a ground on a graph entity, or a history block, madarch shall choose what it shows from the entity's kind as the product's `madarch/kinds.yaml` declares it, and shall name no kind of its own to make that choice: the engine holds no product data (decision 0033, items 7 and 8).

A kind whose declaration says `card: true` shall show the entity's card where a statement is grounded on it — its name and kind, the facts its `details` name, what it is related to, and the way to its page — in place of the code it was read from. Any other kind, and a kind the manifest does not declare, shall keep the code excerpt.

A kind whose declaration names a history shape — `repositories`, `author`, `path`, `membership`, `commit` or `task` — shall show the history block's story in that shape. A kind whose declaration names none shall show the block's problem, naming the manifest and the kind, instead of an empty page.

A `card` that is not a boolean, and a `history` that is not one of the shapes, shall be refused with a finding naming the file, the line and the kind; the refused kind is left out and every other kind of the manifest stands. Both fields belong to a kind that shows a page: a kind whose template policy is `none` and writes one is a finding.

The starter set `madarch new` writes shall declare `card: true` on the eight kinds that showed a card before — `code.service`, `code.package`, `code.operation`, `code.contract`, `code.channel`, `code.message`, `code.database`, `code.table` — and `history` on the kinds that showed a history page before: `repositories` on `product`, `membership` on `code.service`, `code.package` and `code.module`, `path` on `code.file`, `commit` on `code.commit`, `author` on `code.author`, and `task` on `code.task`. The wiki shall show the pages it showed before.

A page that names a kind a fill stands on — the preparation panel's final set and its skipped kinds, a run's page and the
journal of its events — shall name it by the words its declaration gives in the reader's language, whether or not the
navigation lists that kind, and shall name a field by the label its declaration gives. Only a kind the product names
nowhere is the engine's own, and no reader's line names it. A kind the plan leaves unfilled shall state why in the reader's
language, from the reason the plan gives it as a code; the plan's own English words stand for a command and a log.
### Scenario: card-follows-the-declaration
- Given: a fixture product whose manifest declares `card: true` on a graph kind, and a page whose statement is grounded on an entity of that kind
- When: the statement is read, the `card` line is removed from the kind, and the statement is read again
- Then: the ground shows the entity card first, the code lines after the line is removed, and the entity card again when the line is restored

### Scenario: history-follows-the-declaration
- Given: a fixture product whose manifest declares `history: path` on a graph kind, and a page of that kind with indexed history evidence
- When: the history block runs, the `history` line is removed from the kind, and the block runs again
- Then: the block first tells the story in the path shape, then shows its problem naming the manifest and the kind, and tells the story again when the line is restored

### Scenario: presentation-fields-refused
- Given: a manifest whose kind declares `card: yes` and whose other kind declares `history: sideways`
- When: the wiki reads the manifest
- Then: each is one finding naming the file, the line and the kind, with the shapes or the form the field takes, and no other kind is refused

### Scenario: starter-set-keeps-its-pages
- Given: the starter set `madarch new` writes
- When: its manifest is read
- Then: exactly the eight kinds that showed a card before declare `card: true`, exactly the kinds that showed a history page before declare a shape, and every other kind declares neither

### Scenario: kinds-and-fields-named-by-their-declaration
- Given: a product whose manifest declares a kind the navigation leaves out, with a Russian name, and one of its fields with a Russian label
- When: the preparation panel of that kind is read in a Russian wiki, and a run's page of a fill of it
- Then: both pages name the kind by that Russian name and the field by that label, and neither shows the kind's key nor an English field name in their place

### Scenario: skipped-kind-says-why-in-the-reader-s-language
- Given: a plan that skips a kind because the fill does not ask for it, one whose prerequisite has no producer, and one whose manifest declares no producer
- When: the preparation panel is read in Russian
- Then: each states its own reason in Russian by the code the plan carries, and the command's English sentence stands for none of them


## Requirement: views — The views, the listing and the places a kind gets follow its declaration

When a page draws a view of an entity, lists a kind, or places a kind in the navigation, madarch shall choose what it draws from the entity's kind as the product's `madarch/kinds.yaml` declares it, and shall name no kind of its own to make that choice: the engine holds no product data (decision 0033, items 7 and 8).

A kind's declaration shall name the views a page of it may draw — `views` with `c4-component` (the modules of a container and the dependencies between them) and `state` (the transition tables in the bytes of its code) — how the ER view reads its entities (`er: tables`, the tables the entity holds, or `er: links`, the entity as one table and the tables its foreign keys reach), how the end-to-end chain a page draws starts at its entities (`sequence: route` at the entity itself, `sequence: symbol` at the route that reaches it), the part its entities play in the system view (`system: container`, `data-store` or `channel`), what the definition block finds in them (`definition-block: contract`, `operation` or `channel`), the form of its listing page (`listing: operations`) and where it stands in the navigation (`nav: own-page` or `nav: loop`). A kind that declares none of them shall draw none: a view the manifest does not give the kind is a refusal naming the manifest's file and the kind's line, and a listing is the plain table of names and places.

The containment a view reads shall stay the graph's: the tables an entity holds are the tables the data model extractor files under its key, and an entity that holds none shall draw the ER block's «The graph holds no table here.» exactly as it did before the kind's declaration chose the reading.

The two traits the wiki app draws by — the listing's form and the kind's place in the navigation — shall travel in the kind summary the app already receives, so that no screen of the app holds a kind of its own.

Every value shall be refused with a finding naming the file, the line and the kind when it is not one the engine can draw, and the refused kind is left out while every other kind of the manifest stands. Every field belongs to a kind that shows a page: a kind whose template policy is `none` and writes one is a finding.

The extractors' own vocabulary shall stay the engine's (decision 0033, item 7): a view reads the facts the extractors publish — a database's tables, a table's columns and foreign keys, the files an entity's code stands in — and those names are never the product's kinds.

The starter set `madarch new` writes shall declare `views: [c4-component, state]` on `code.service` and `views: [state]` on `code.package`, `code.module`, `code.file` and `code.symbol`; `er: tables` on `code.database` and `er: links` on `code.table`; `sequence: symbol` on `code.symbol` and `sequence: route` on `code.route`; `system: container` on `code.service`, `system: data-store` on `code.database` and `system: channel` on `code.channel`; `definition-block: contract` on `code.contract`, `definition-block: operation` on `code.operation` and `definition-block: channel` on `code.channel`; `listing: operations` on `code.operation`; and `nav: own-page` on `task` and `doc.term`, `nav: loop` on `question` and `correction`. The wiki shall show the pages it showed before.

### Scenario: views-follow-the-declaration
- Given: a fixture product whose manifest declares `views: [c4-component]` on a graph kind, and a page of one of its entities
- When: the component view is drawn, the `views` line is removed from the kind, and the view is drawn again
- Then: the first drawing is the entity's modules, the second is refused with a sentence naming the manifest's file and the kind's line, and the modules are drawn again when the line is restored

### Scenario: er-follows-the-declaration
- Given: a fixture product whose manifest declares `er: tables` on a database kind and `er: links` on a table kind, with one database, its tables, their columns and a foreign key between two of them
- When: the ER view of the database is drawn, the `views` lines are removed, and the view is drawn again
- Then: the database's view is its tables with their columns and the foreign key, the drawing without the declaration is refused, and the tables are drawn again when the lines are restored

### Scenario: er-empty-holds-no-table
- Given: a fixture product whose manifest declares `er: tables` on a database kind, and a database of the graph that the data model extractor filed no table under
- When: the ER view of that database is drawn
- Then: it is the block it was before the declaration chose the reading — no element, no edge, no marker, the sentence «The graph holds no table here.», and the way up to the containers — and a database the graph holds tables under is drawn with them

### Scenario: system-part-follows-the-declaration
- Given: a fixture product whose manifest declares `system: container` on a graph kind
- When: the system view, the entity's neighbourhood and its treemap are drawn, and the `system` line is removed
- Then: the container is drawn, its neighbourhood carries the system view's rows and its treemap covers the folder its code stands in; without the line no container is drawn, no system row is added and the treemap covers every file of the product; restored, all three return

### Scenario: definition-follows-the-declaration
- Given: a fixture product whose manifest declares `definition-block: contract` on a contract kind and `definition-block: operation` on an operation kind, with a contract that declares one operation
- When: the definition block is drawn on the contract, the lines are removed, and the block is drawn again
- Then: the block draws the contract's operation row, the drawing without the declaration is the block's problem naming the manifest's file and the kind's line, and the row is drawn again when the lines are restored

### Scenario: listing-follows-the-declaration
- Given: a fixture product whose manifest declares `listing: operations` on a graph kind
- When: the kind's entities are listed, the line is removed, and they are listed again
- Then: the first listing carries the operations the contracts declare and what serves and calls each one, the second is the plain table of names and places, and the first returns when the line is restored

### Scenario: navigation-follows-the-declaration
- Given: a fixture product whose manifest declares `nav: own-page` on one kind and `nav: loop` on another
- When: the wiki's status is read
- Then: each kind's summary carries the place its declaration names, and a kind whose declaration names none carries none

### Scenario: view-traits-refused
- Given: a manifest whose kinds declare a view the engine cannot draw, an unknown system part, an unknown sequence form, an unknown definition form, an unknown listing form and an unknown navigation trait
- When: the wiki reads the manifest
- Then: each is one finding naming the file, the line and the kind, with the vocabulary the field takes, and no other kind is refused

### Scenario: starter-set-keeps-its-views
- Given: the starter set `madarch new` writes
- When: its manifest is read
- Then: exactly the kinds that drew a component view, an ER view, a state view, a chain, a system part, a definition, an operations listing or a place of the navigation declare it, and every other kind declares none

### Scenario: starter-set-shows-the-same-pages
- Given: the generated training repository, and a product `madarch new` made from it and filled, at the revision this change starts from and at this one
- When: every page of the product, every kind's listing, every diagram view each page asks for and every kind's map is rendered at both revisions
- Then: the pages, the listings, the views, the maps, the findings and the home are the same, and the kind summaries differ only in the listing form and the navigation place this change moves into the manifest

## Requirement: workflows — The starter set declares the four workflows, and a check refuses a missing stage or an input without a producer
The starter set `madarch new` writes shall declare the product's workflows in
`madarch/workflows.yaml`, beside the kinds and the POV: the four the engine
ships — first fill, update by commit, branch/worktree and history point. A
workflow is a named set of the engine's stage ids; the stages' capabilities give
the order, so no edge is declared in the file, and a stage is engine code
referenced by id. A workflow declares its status: an `implemented` workflow
names stages the engine can run today, and a `planned` one says the engine has
no stage for it yet, may name no stages, and a stage it names must still be one
the engine's stage registry holds. The first fill names the stages of the fill
as the registry holds them today, and every stage a plan reads an input of has a
producer among the workflow's own stages.

A mechanical check, run by `bun run check` over the starter set and by the
wiki's own read of a product's manifest, shall refuse a workflow naming a stage
the engine's stage registry does not hold, and, for an implemented workflow, a
stage whose required input no other stage of the workflow produces, named by the
path the stage graph derives (`modules → symbol → syntax`), and a cycle of the
workflow's stages. Every refusal of a stage shall name the file, the line, the
workflow and the stage, and a refusal of the file or of a workflow's own fields
shall name the file, the line and the workflow; one defect shall be one finding,
and a workflow the reader refuses shall be left out while the others stand. The starter set passes it, and a
valid workflow is read without a finding.

Declaring, reading and checking a workflow shall change no run: which stages a
run enables from its workflow, and how a commit, a branch or a history point
starts a run, is the orchestrator's and lands with later stages.

### Scenario: starter-set-workflows
- Given: a product made by `madarch new`
- When: its `madarch/workflows.yaml` is read
- Then: it holds the four workflows, first fill names the stages the engine's stage registry holds today, and update by commit, branch/worktree and history point are planned with no stages

### Scenario: workflow-refusals
- Given: a workflows manifest with a stage id the registry does not hold, an implemented workflow whose stage reads an input no stage of the workflow produces, and a cycle of the workflow's stages
- When: the workflows are checked
- Then: each is refused with the file, the line, the workflow and the stage, and the check exits 1

### Scenario: workflow-reads
- Given: a workflows manifest naming stages the registry holds whose required inputs each have a producer among them, and a planned workflow naming no stages
- When: the workflows are read, by `bun run check` or by the wiki's own read of the product
- Then: every workflow reads without a finding and the wiki's manifest findings hold none of its own

## Requirement: logs — Every log madarch keeps is one page, and an agent's exchange is recorded with the run
madarch shall record every agent unit's whole exchange itself, with the run, beside the run's trace: the prompt it sent
(the plugin's instructions, the graph files the unit could open, the unit's task and the output contract), every kept
step the agent streamed (its messages, its thoughts, each tool call with its answer and the file it named), every file it
opened through madarch's file callbacks with its line range and size, the answer it returned, the agent's own usage
report, its model, its session and the moments it started and ended. The record shall be bounded, and a cut shall be
said; it shall never hold an environment value, an authentication header or the adapter's standard error; a unit that
failed shall keep what it was given and why it failed; and the record shall be trimmed with the run's trace. Each plugin
run's standard error shall be kept with the run as well.

The wiki shall draw a log with one log viewer: a row of the moment, the level, the source and the message, the moment in
the reader's clock and language with one time per row, the level as a shape rather than a word, the message in
monospace, a virtualised list for many thousands of rows, a live tail with its pause, a copy of a row or of the text a
reader selected, filters for the source, the level, the run and a window of time through the kit's own one-choice menu
and moment field, a text search whose matches are marked, and empty and loading states in the reader's language. An
error's row shall open its whole text, its stack and its context.

The wiki shall have one Logs page that reads every log madarch keeps for the product and the knowledge root through one
read route, with paging, the viewer's filters and a live tail while a run goes on: the server's records, the fills'
records, each plugin run's standard error, each agent unit's exchange, the store's PostgreSQL log, and a run's spans when
they are asked for. The engine's own events shall travel as a code with their arguments and be worded from the locales,
so a page in either language shows words of that language; text madarch did not write — a plugin's standard error, the
store's log, a message with no code — shall stand as it was written and be marked as quoted; and a field whose name
speaks of a token, a secret, a password, a key, a cookie or a credential shall never be answered. The page shall have
one heading.

The run page shall keep a short journal of the run's key transitions, a repeated transition said once with its count,
and every failure with the failure's own words and the file and line it stands at, the next action in words, and a link
to its row in the Logs page; the run's time per stage shall be named in the reader's words, never by an engine id.

The run page's card of what the agent was given and returned shall say a run that goes on and holds no exchange yet as one
whose exchange is still to come — the record is written when the agent's call returns — and only a finished run shall say
that it held no agent work.
### Scenario: exchange-kept
- Given: a scripted agent unit that reads two graph files through the host's file reads and answers one JSON result
- When: the run ends
- Then: the run's record holds the prompt as sent, the unit's task, the two opened files with their sizes, every streamed step, the answer, the agent's reported tokens and the moments of the turn, and no environment value of the adapter stands in it
### Scenario: exchange-kept-on-failure
- Given: a scripted agent unit whose adapter ends with a failure, and a plugin unit whose standard error is not empty
- When: the run ends
- Then: the failed unit's record says why it failed, and each plugin run's standard error stands beside the run's trace
### Scenario: logs-page-words
- Given: a run whose log holds engine events and a plugin's standard error line, opened in Russian
- When: the Logs page opens filtered to the run
- Then: every engine row is worded in Russian from its code, the plugin's line stands as it was written and is marked quoted, each row carries one time in the reader's clock, the level is a shape, and the page has one heading
### Scenario: logs-page-filters
- Given: the Logs page open on a run
- When: the reader chooses a source, a level and a run, sets a window of time and types a text
- Then: each choice is the kit's own control, the page reads again with it, a match in a row is marked, and the live tail stops when it is paused and continues when it is resumed
### Scenario: run-journal
- Given: a run whose unit fails after a retry, with the plugin's own error naming a file and a line
- When: its page is read
- Then: the journal says the transition once with its count, states the failure's own words with the file and the line, the next action, and a link to the row in the logs, and names the time per stage in the reader's words

### Scenario: live-run-exchange-still-to-come
- Given: a run that is running, whose agent has started its first call and holds no saved exchange, and a run that finished without one
- When: each run's page is read in Russian
- Then: the live run says its exchange appears once the call finishes, and only the finished run says it held no agent work


## Requirement: agent-questions — An agent's open question reaches the person where the failure is shown
A question an agent opens through `open_question` while it fills a kind shall stand where the person meets the failure:
in the product's Problems listing — the open total the navigation's «Ждёт вас» counts — and on the run's own page.

The Problems listing shall show such a question as a rule of its own, in the wiki section, open while the question
carries no person's answer and closed once one stands, and shall quote the agent's words exactly as the agent wrote
them, name the entity the question is about and offer the answer there: the row carries the answer field, written
through the one authored path a person's edit takes everywhere (the question's own revision read first), so saving the
answer closes the row and «Ждёт вас» counts one fewer at once. Every word the engine itself says is said in the
reader's language. A question the loop writes from a Markdown file carries that file and is read on its own page, never
as a row of this rule.

The ownership of a question shall be one fact read in one place: a question is an agent's by the edge its attempt keeps
(`system.agent-journal-question-attempt`), never by what its rows carry or lack, and the page journal, a run's page and
the Problems listing shall take their slices of that one projection rather than each deciding for itself.

A run's page shall name the questions the run's own agent attempts opened, each with the agent's words, the person's
answer once one stands and a link to the page where the person answers, and shall never show another run's question.
The run's questions shall stand on the run's page whether or not the run ended for a cause: a run that published its
entities can still have asked a person something. Text the agent wrote shall stand as it was written and be marked as
the agent's words; it shall never be translated on the fly.

### Scenario: problems-row
- Given: a product whose agent opened a question on an entity through `open_question`, and no person answered it
- When: the Problems listing is read
- Then: it holds one row of the agent-question rule quoting the agent's own words, naming the entity the question is about, offering the answer field, and the open total counts it

### Scenario: answer-closes-the-row
- Given: the Problems page open on that row and a person's answer typed into it
- When: the person saves the answer
- Then: the answer is written through the authored path with the question's own revision, the listing is read again, and the row is closed while «Ждёт вас» counts one fewer

### Scenario: answered-question-closed
- Given: the same question once a person has answered it
- When: the Problems listing is read
- Then: the row stands closed and the open total no longer counts it

### Scenario: ownership-is-the-attempt-link
- Given: two questions of the product's kind that carry no file of their own — one an attempt named, one it did not
- When: the Problems listing, the page journal and a run's page read their slices
- Then: only the one an attempt named is an agent's question, and all three reads say so from the same edge

### Scenario: loop-question-stays-on-its-page
- Given: a question the loop writes from a Markdown file under the product's questions folder
- When: the Problems listing is read
- Then: no agent-question row names it, and the question stays on its own page

### Scenario: run-card
- Given: a run whose agent unit abstained and opened one question, a second run that opened none, and a third that published its entities and ended for no cause with one question open
- When: each run's page is read
- Then: the first and the third name the question with the link to the page where a person answers it and the agent's words marked as the agent's, and the second shows no question at all
