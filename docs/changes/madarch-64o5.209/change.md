# A catalogue is read when its folder settles, and only where the catalogue is

Change: madarch-64o5.209
Base: 81e722f69105814a59da9230e36175d9789fc82b
Tasks: madarch-64o5.209
Kind: no-behavior

## Intent

The api role answers every page `503 publication: pending` while a product's catalogue is being published, and the
daemon published the whole catalogue whenever *anything* in the product's folder changed: the watch called
`validateProductManifests` — every `madarch/kinds/domain/entity/domain.yaml` read and checked, then a store
transaction — for any event whose name ended `/plugin.json`, was a catalogue file, or whose event was a rename, whatever
path it named.

A product is a Git checkout, and a fill runs git in it. Measured on box `alx1717-kinds-loop-209` (arm64, 2 vCPU,
Linux guest, bun 1.4.2): one `git status --porcelain` in a fresh checkout delivered **107 events** to a recursive watch
of that folder — `.git/HEAD.lock`, `.git/index.lock`, `.git/index`, `.git/config.lock`, `.git/objects/…` — and **none of
them is a file the catalogue holds**. A fill that reads its working tree runs git once per unit and per stage, so a fill
of a two-product home is a stream of such writes. Every publication sets the product's state to `pending` first and
back to `published` when it ends, and the publications are queued one behind the other, so a stream keeps the state
`pending` for as long as it lasts: every page answers 503 meanwhile and the process validates a catalogue at 100 % CPU
for the whole fill. That is the loop of ALX-2087 on `f63a3be9a`: 1 482 514 `fs.read` spans of `madarch/kinds/*.yaml`,
1.35 GB of trace, 15+ minutes, after a fake-agent fill.

A watch now publishes a catalogue only for a change to a path the catalogue is read from — `madarch/catalog.yaml`, the
kind declarations under `madarch/kinds/`, `madarch/workflows.yaml`, `madarch/plugins.lock`, the retired
`madarch/kinds.yaml` layout, the plugin manifests and contracts the catalogue declares (`…/plugin.json`,
`…/contract.json`) and the page templates its kinds name — and only once the folder has been quiet for
`MANIFEST_QUIET_MS` (150 ms). A save that arrives as several events is one publication, and a stream that never settles
publishes nothing at all, so the catalogue that stands keeps answering instead of every reader waiting for one that is
always being written. A change at a path the catalogue does not hold publishes nothing; an event that names no path is
still read whole, because nothing says what moved.

## Rationale

The wrong thing was the watch's choice of what asks for a publication, not the publication: validation and the store
transaction are cheap beside a kill and must run in full when the catalogue's own text changes. Narrowing the paths
removes the source of the stream at its cause, and the quiet period makes one save one publication rather than one per
event. Against the alternative of keeping every path but coalescing harder: a debounce alone still queues a catalogue
per `git status` once git writes pause, and a fill leaves no such pause. Against refusing readers a 503 while a
re-publication of an already-published catalogue runs: `pending` is the state that stops a reader preparing a store
schema while the catalogue that names it is being replaced (decision 0039's startup publication), so the state stays
what it is and only the events that reach it are narrowed.

The 150 ms is measured, not picked: four saves of one file in a burst reached the watch as one callback holding two
events, 0.01 ms apart, while two saves 250 ms apart arrived 250 ms apart. A quarter of a second would publish a
deliberate second edit as part of the first; 150 ms keeps a save's own split (a write and the rename beside it, a
folder and the file in it) in one publication and still reaches the reader far inside the two seconds
`product-wiki/live` allows. `MANIFEST_QUIET_MS` is exported and named in the change's test, so no test holds the number
of its own.

## Out of scope

- The publication itself: what a validated catalogue writes, the fingerprint that keeps an unchanged catalogue from
  being rewritten, and the words of the 503 answer are unchanged.
- The daemon's other watches — the products home, the own wiki and the update watch after a commit — keep their own
  rules; only the catalogue watch's choice of what asks for a publication was wrong.
- `madarch-64o5.199` (a starter's one plugin installation) and `madarch-64o5.212` (the `Home` page's read), which the
  same acceptance run raised; and the 503 answered when a publication genuinely fails.

## Preserved contracts

- product-wiki/live: an edit to the catalogue's own files still reaches the open wiki, now one publication after the folder has been quiet for 150 ms rather than one per event, and far inside the two seconds the requirement allows.
- server/serves-wiki: a served product's pages are read from the catalogue the daemon published, and a product whose catalogue is being published or could not be published answers 503 naming that reason instead of a broken page.

## Coverage

- product-wiki/live: test
- server/serves-wiki: test

## Where it is seen

Kind: internal
Place: the products home of a running `madarch serve`, read at the wiki and in the daemon's log
Reason: nothing a person reads or types changes: the pages, the 503 answer and the catalogue's contents are the same; what changes is which file changes ask for a publication, which no reader can see except as a wiki that keeps answering.

1. Start `madarch serve` on a home with two products, open a product's wiki, and run a fill: the pages answer with the
   published catalogue throughout instead of `503 publication: pending`, and the daemon's log names no catalogue
   publication for the git writes the fill makes.
2. Edit a kind's declaration (`madarch/kinds/domain/entity/domain.yaml`) or `madarch/catalog.yaml`: the wiki shows
   the declaration's kinds after one publication, within the two seconds `product-wiki/live` allows, and the log holds
   one `catalogue.publish` line for that edit rather than one per file event.

## Design and decisions

- **Where a change is read** (`catalogueChange` in `src/product/manifest-watch.ts`): the folders the catalogue declares
  itself in (`madarch/kinds/`), the files its text is (`madarch/catalog.yaml`, `madarch/workflows.yaml`,
  `madarch/plugins.lock`, the retired `madarch/kinds.yaml`), the plugin files it names, and the page templates of the
  kinds it declares (kept per folder from the last valid read). An event with no path is read whole.
- **When it is read** (`settle`): a per-folder timer of `MANIFEST_QUIET_MS` restarted by each change; the publication it
  asks for is the one `refresh` already serializes per folder. The timer is cleared by `stop()` and by a folder the home
  watch drops, so a stopped daemon publishes nothing and a removed product leaves no timer.
- **Direct reads are untouched**: `refresh(folder)` stays the call the daemon makes at startup and when the home watch
  finds a new product, and it reads at once rather than through the quiet period.

## Acceptance evidence

- `bun test test/manifest-publication.test.ts` on box `alx1717-kinds-loop-209`: 43 pass, 0 fail in 15.91 s.
- The change's own case fails on the tree without the fix: with the watcher's old handler restored and
  `MANIFEST_QUIET_MS` kept exported, `a change outside the catalogue publishes nothing, and a settled edit publishes
  once` fails at its first assertion with 27 publications where none is expected — one per event of a `git status` and
  eight renames inside `.git`.
- On a clean `git worktree add --detach` of the change's commit in the same box (`bun install --frozen-lockfile`,
  nothing else): `bun run check` exits 0 (494 architecture violations, all listed), and
  `bun test test/manifest-publication.test.ts test/wiki-refusal-boundary.test.ts test/knowledge-publication-state.test.ts`
  is 57 pass, 0 fail in 20.37 s. The document gate is clean for this change (`check --phase feature`).

## Blocking questions

None.
