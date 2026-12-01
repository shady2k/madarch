# Measure the first read of the owner's path and decide whether a warm-up before ready is worth it

Change: madarch-64o5.171
Base: 5bb749ac08dde66f9ce1f2c245c63ff7979e7a90
Tasks: madarch-64o5.171
Kind: supporting

## Intent

The owner's path after a clean start is `madarch serve`, open the address, the wiki reads its first
page. The question carried by madarch-64o5.171 was whether that first read should be warmed before
`ready`, and which thresholds the readiness may be held to.

Measured on `235f6c367a22f33d9855418cac77aa325f7eaaa9` in the box `alx1717-64o5-171` (amd64,
4 vCPU / 8 GiB), product made by `madarch init --template everything` (120 kinds) with a three-file
code repository linked, no fill pressed, the wiki app's own `BOOTSTRAP_QUERY` issued twice with
identical parameters before anything else read the product. Every read ran over the server's
`POST /graphql`; nothing called product code directly. Five clean starts, each from no server and no
PostgreSQL process of the store (`src/product/cli.ts` `serve`, the standalone path that pays its own
store preparation): three on a product whose catalogue is already published, one probe start and one
on a fresh product. The claims below about which caches a read fills were re-read in the code of this
record's base, `5bb749ac08dde66f9ce1f2c245c63ff7979e7a90`.

The answer is **no warm-up**: it moves the same wait from the first read into `start -> ready` and
buys nothing on the owner's path. The figures below are the evidence; the thresholds are the guard
rails the numbers justify.

## Out of scope

- **A change to the code.** No warm-up is implemented because the measurement does not justify one.
  The `warm()` the server already calls on a browser's first page request stays as it is.
- **Making the cold start cheap.** Two costs the measurement exposed are named below and belong to
  their own tasks: the catalogue publication inside a fresh product's first read (~32 s here) and
  the read process's own first answer (~10 s here). Neither is fixed by this change.
- **A measured warm-up run.** The column that shows a warm-up is a projection from the measured
  figures; no run with a warm-up before `ready` was made.
- **The fill path of the acceptance stand.** The stand's own runs are not repeated here.

## Rationale

### A clean start of a product whose catalogue is already published (three runs)

| Run | start→ready | ready→first answer | first read | second identical read | start→first data |
| --- | --- | --- | --- | --- | --- |
| 1 | 16 106 ms | 11 673 ms | 11 457 ms | 1 043 ms | 27 779 ms |
| 2 | 14 246 ms | 11 279 ms | 11 102 ms | 995 ms | 25 525 ms |
| 3 | 14 303 ms | 11 228 ms | 11 027 ms | 1 120 ms | 25 532 ms |

The answer is identical in all six reads (149 524 bytes, 146 KiB; navigation counts for all 120
kinds; `structureRevision` equal), so both reads are the same document with the same parameters.

Where the first read's 11 027 ms goes (run 3). The figures do not add up as separate buckets: the
statements are inside the span time, and the read's own spans are not in the server's trace file.

- **SQL: 1 288 ms over 293 statements**, from PostgreSQL's own statement log. The biggest single
  statements are 262, 132, 90, 83 and 78 ms; the 53 largest are below 262 ms, so nothing here is one
  slow query. Every one of these statements is wrapped in a `db.query` span, so this time lies
  inside the span time and is never added beside it.
- **The span families the start's trace names around the read**, 2 219 ms together: `fs.read` 629 ms
  (the product folder's files), `store.prepare`/`schema.request` 568 ms, `net.fetch` 561 ms,
  `manifest.readPublished` 211 ms, `graph.records.*` 156 ms, `records.repositoryFacts` 94 ms. This
  is an excerpt of the trace with nesting in it, not a total for the read: the read itself runs in a
  read worker process (`src/render/read-worker.ts` spawns it, `src/graph/read-worker.ts` answers),
  and a trace run is opened by the process that serves the request, so the `db.query` and `fs.read`
  spans that process opens do not reach the server's `traces/` file. No span total for the read is
  stated here, and none was measured.
- **The rest is in no span at all:** even if every one of those 2 219 ms lay inside the read and none
  nested, at least 8 808 ms of the 11 027 ms would still fall outside every named span. A probe on a
  fourth clean start places it: a *trivial* document (`query Probe { bootstrap { language } }`) as
  the very first read took 11 237 ms, and the page's own document read straight after took 1 183 ms,
  then 970 ms and 1 071 ms. The unspanned seconds are the read worker's own first answer — its
  process start and the modules it imports — which is what the trivial probe pays as well.

The second identical read costs 1.0–1.1 s: 762 ms of SQL over 52 statements and about 350 ms of
answer processing. It is fast because the process is warm and because every derived thing a page
read derives is now held — see the caches below — not because any of them holds the data a page
reads.

### A fresh product: the first read that publishes the catalogue (one run, read deadline raised to 180 s)

| start→ready | ready→first answer | first read | second identical read | start→first data |
| --- | --- | --- | --- | --- |
| 16 126 ms | 32 716 ms | 32 499 ms | 1 376 ms | 48 842 ms |

- **SQL inside the first read: 13 215 ms over 913 statements**, plus 2 766 ms over 534 statements
  before it (the launcher's store and schema preparation).
- The publication is one write: `manifest.publishDeclarations` and nine `graph.write.publishBatch`
  calls; the largest statements are `SET CONSTRAINTS ALL IMMEDIATE` at 3 664 ms and 981 ms and edit
  executions of the assertion insert at 2 135, 1 106 and 812 ms.
- The second read of the same document costs 1 376 ms (917 ms SQL over 54 statements): once the
  catalogue is published the first answer is the steady-state answer. The publishing read is about
  23.6 times that steady-state read (1 376 ms here), and about 2.9 times the cold first read of the
  published path (11 027 ms here).

**A fresh product's first read does not survive the default read deadline.** The same path with
`MADARCH_READ_DEADLINE_MS` left at its default 30 000 on a first product answered, after 42 332 ms,
`the read did not finish within 30000 ms` — the person's first page is an error, and a reload then
reads the published catalogue. This is the threshold the owner's note of 2026-11-23 allows raising
with a justification; the justified change is below.

### PostgreSQL shared buffers and the application caches

Per read, the deltas of `pg_stat_database` and `pg_statio_user_tables` of the store:

| Read | db blks_hit | db blks_read | heap hit / read | index hit / read |
| --- | --- | --- | --- | --- |
| clean start, first read (runs 1–3) | 205 092–209 929 | 1 157–1 194 | 69 512–69 880 / 270–273 | 116 860–117 180 / 601–606 |
| clean start, second read (runs 1–3) | 175 169–177 893 | 77–120 | 61 122–61 232 / 5 | 106 657–106 907 / 15 |
| fresh product, first (publishing) read | 2 967 283 | 596 | 1 141 529 / 4 | 1 733 786 / 232 |

The hit ratios differ by row and are not all above 99.9 %: the cold first read answers 99.42–99.45 %
of its blocks from shared buffers (`205 092–209 929 / (205 092–209 929 + 1 157–1 194)`), the second
read 99.93–99.96 %, the publishing read 99.98 %. The cold start's ~1 168 block reads are about 9 MB,
and the block reads are not where the 11 s goes.

A page read does fill application caches, and the second identical read is answered with them warm.
In the read worker, `src/graph/graphql-execute.ts` holds three, all keyed by the catalogue's own
revision read inside the page's snapshot:

- `models` — the derived model of one publication (schema and SDL), four held (`MODELS_HELD`);
- `schemas` — a built `GraphQLSchema` per SDL, eight held;
- `templateCache` — the page templates per publication and per template-entity revision, four held.

`src/graph/read-worker.ts` adds the worker's own connection pool (`warmOwner`, two sessions, reused
across reads) and the diagram pictures. In the API process, `src/knowledge/product.ts` keeps the
store opening in flight and the opened reader (`this.opening`, `this.reader`), the parsed manifest
in `manifestMemo` and the kind counts in `kindCountsCache` — the manifest and `/api/status` paths,
not a page read. None of these holds the rows a page reads: that part is the SQL above.

The caches are warmed by the first read of *any* document, `query Probe { bootstrap { language } }`
included: it goes through the same `executeGraphql`, so `modelOf` derives and holds the model and
its schema and `templatesFor` reads and holds the templates, and the same first read pays
`Product.open()` in the API process. That is what the probe's 11 237 ms bought, and why the page
document straight after it cost 1 183 ms.

### Why a warm-up before ready is not the answer

A warm-up of the same read before `ready` would move the numbers, not shrink them. The second column
is arithmetic on the measured figures above, not a separate measured run:

| Path | today (measured) | with a warm-up before ready (projection, not measured) |
| --- | --- | --- |
| clean start, published catalogue | ready at 14.2–16.1 s, first data at 25.5–27.8 s | ready at ~25.5–27.8 s, first data at ~26.5–28.9 s |
| fresh product | ready at 16.1 s, first data at 48.8 s | ready at ~48.6 s, first data at ~50.0 s |

`start -> first data` is unchanged (±1 s, the warm-up read is one more read), and readiness arrives
11 s later on a restart and 33 s later on a fresh product. The server's own start probe (`madarch
daemon`'s HMAC answer, the daemon's address line) waits on that readiness, so the wait would move to
a place where nothing is drawn yet.

A fresh product is the one place the trade looks different, and the projection says why it does not
change the answer. Its first read costs 32.5 s, which does not fit the default 30 s read deadline
(the refusal measured above), so a warm-up before `ready` would let the first page answer inside the
deadline — at the price of a `serve` that reports ready about 33 s later. The justified change
below takes the other road on purpose: the publishing read gets a longer deadline of its own and the
first page answers, while readiness stays where a person already waits for it.

### The thresholds these numbers justify

Guard rails, not targets: each one is 1.44–2.68 times the figure it guards — the shared box and a CI
runner are slower than an idle one — and all stay below the 60 s hang guard.

- `start -> ready` on the box's shape: **≤ 30 000 ms** (measured 14 246–16 126 ms; 1.86×).
- `ready -> first answer` after a clean start with a published catalogue: **≤ 20 000 ms**
  (measured 11 228–11 673 ms; 1.71×).
- A second identical read in the same process: **≤ 3 000 ms** (measured 995–1 376 ms; 2.18× at the
  worst figure, 2.68× at the best).
- `start -> first data`: **≤ 40 000 ms** (measured 25 525–27 779 ms; 1.44×).
- A fresh product's first read, which publishes the catalogue: **≤ 60 000 ms** (measured 32 499 ms;
  1.85×), and it must not be cut by the 30 s read deadline. **A justified rise of that deadline is
  needed here:** a publication that costs 23.6 times the steady-state read cannot be held to the
  steady-state bound, or a person's first page is the refusal measured above.

### An open page sees accepted changes while the fill runs

The fill was pressed (plugins-only, `code.repository`, `code.directory`, `code.file`) on a clean
start of the same product while a reader asked the navigation query every 250 ms, the whole command
run inside `scripts/plugin-sandbox-cgroup.sh` (the box gives madarch no cgroup of its own, so a fill
outside that wrapper is refused by `src/plugin/sandbox-probe.ts`: *plugins cannot be isolated on this
machine*; the product's isolation switches were left untouched).

- The run went `planning: 0`, `running: 0`, `running: 3`, `succeeded: 3` code files; 12 reads during
  the run.
- The 3 `code.file` and 2 `code.directory` entities were already visible in an answer whose run state
  was still `running`, 1 873 ms into the run — the accepted operations are visible at once, per
  ADR 0039 item 24, and the fill went on.
- Reads kept answering: median 1 776 ms, slowest 2 521 ms (the first, cold one), so an open page is
  not blocked by the running fill.

## Preserved contracts

None.

## Coverage

None.

## Where it is seen

Kind: internal
Place: the first answer of a product's wiki after a clean start, and a fresh product's first read that publishes its catalogue
Reason: the numbers live in a start's own records (startup phases on stderr, the server's span trace under the store's `traces/`, PostgreSQL's statement log) and in the shared-buffer counters of the store's database, not on a page.

1. Start a product's wiki with `madarch serve --product ./product --port 8641 --no-open`, measure from the spawn to the address line, then `POST http://127.0.0.1:8641/graphql` with the wiki app's bootstrap document twice with identical parameters, and read `pg_stat_database` and `pg_statio_user_tables` before, between and after the two reads.
2. On a product whose catalogue is already published, the first answer is 11.0–11.7 s on the box and the second is 1.0–1.1 s.
3. On a fresh product, the first answer publishes the catalogue and costs 32.5 s here, above the default 30 s read deadline.
4. A warm-up of that read before `ready` leaves `start -> first data` unchanged and delays `ready` by the same 11 s or 33 s.

## Blocking questions

None.

## DONE WHEN

Three measured clean starts of the published-catalogue path and one of a fresh product's publishing
read are recorded with their timelines, the SQL and span figures state how far the breakdown reaches
and where it stops, the shared-buffer and application-cache figures are recorded, and the visibility
check and the decision are here. The warm-up column is marked as a projection, and no product code
changes.
