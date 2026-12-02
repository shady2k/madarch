# Measure the first read of the owner's path and decide whether a warm-up before ready is worth it

Change: madarch-64o5.171
Base: 6a4945695d9e51bac518a1f8559f03332a70da1f
Tasks: madarch-64o5.171
Kind: supporting

## Intent

The owner's path after a clean start is `madarch serve`, open the address, the wiki reads its first
page. The question carried by madarch-64o5.171 was whether that first read should be warmed before
`ready`, and which thresholds the readiness may be held to.

Both runs were measured side by side on one product: the cold start, and the same start with the
first read actually warmed before the address line a person reads as ready. Measured on
`6a4945695d9e51bac518a1f8559f03332a70da1f` in the box `alx1717-171-bench` (`mac-mini`, arm64, 2 vCPU /
4 096 MiB, image `madarch-3`, Bun 1.4.2, PostgreSQL 18.6.1 as the store's own server), product made
by `madarch init --template everything` (120 kinds) with a three-file code repository linked
(`README.md`, `src/index.ts`, `src/util.ts`, commit `a013070`). The product's catalogue is published,
and one deterministic plugins-only fill had already run on it — the one the visibility check below
measured, 3 files and 1 folder — so its pages hold what an owner sees after one fill and no model
turn. The wiki app's own `BOOTSTRAP_QUERY` was issued twice with identical
parameters before anything else read the product. Every read ran over the server's `POST /graphql`;
nothing called product code directly. Six clean starts of the published-catalogue path (three cold,
three warmed) and two of a fresh product. Every start began with no `madarch` server and no
PostgreSQL server of the store — the runner counted the server processes before and after each start
and printed 0 both times — and each paid its own store opening and its own server
(`src/product/cli.ts` `serve`, the standalone path). The warm-up of the three warmed runs is the
wiki's own document, issued to the server's `POST /graphql` before the address line; it is a
diagnostic hook in `src/product-wiki/serve.ts` that is not part of this change and is not in the
tree.

The answer is **no warm-up**: it moves the same wait from the first read into `start -> ready` and
costs 82–196 ms more before the first data. The figures below are the evidence; the thresholds are
the guard rails the numbers justify.

## Out of scope

- **A change to the code.** No warm-up is implemented: the measurement does not justify one. The
  `warm()` the server already calls on a browser's first page request stays as it is.
- **Making the cold start cheap.** Two costs the measurement exposed are named below and belong to
  their own tasks: the read worker's own first answer (~1.4 s here) and the catalogue publication
  inside a fresh product's first read (~4 s here). Neither is fixed by this change.
- **The background server.** The six starts run the foreground `madarch serve`, where the address
  line is the ready signal. `madarch start`'s server (`src/product/daemon.ts`) is not measured.
- **The fill path of the acceptance stand.** The stand's own runs are not repeated here.

## Rationale

### A clean start of a product whose catalogue is already published (three runs per mode)

Cold, no warm-up — the address line, then the document twice:

| Run | start→ready | ready→first answer | first read | second identical read | start→first data |
| --- | --- | --- | --- | --- | --- |
| 1 | 1 921 ms | 1 525 ms | 1 525 ms | 146 ms | 3 446 ms |
| 2 | 1 951 ms | 1 497 ms | 1 497 ms | 137 ms | 3 448 ms |
| 3 | 1 934 ms | 1 553 ms | 1 553 ms | 141 ms | 3 487 ms |

Warmed — the same document, warmed to a finish before the address line:

| Run | warm-up read | start→ready (with the warm-up) | ready→first answer | first read | second identical read | start→first data |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 546 ms | 3 498 ms | 144 ms | 144 ms | 146 ms | 3 642 ms |
| 2 | 1 494 ms | 3 423 ms | 146 ms | 146 ms | 150 ms | 3 569 ms |
| 3 | 1 529 ms | 3 486 ms | 154 ms | 154 ms | 158 ms | 3 639 ms |

The answer is identical in all twelve reads of the six runs (149 534 bytes, 146 KiB; the same sha256),
so every read is the same document with the same parameters. The warm-up read answered 200 with the
same 149 534 bytes, and its own duration plus the cold start's readiness accounts for the warmed
readiness: 1 921 + 1 546 = 3 467 ms against 3 498 ms measured, a 31 ms difference of one run's noise.

### What a warm-up moves, measured

| Path | today (measured) | with a warm-up before ready (measured) |
| --- | --- | --- |
| clean start, published catalogue | ready at 1 921–1 951 ms, first answer at 3 446–3 487 ms | ready at 3 423–3 498 ms, first answer at 3 569–3 642 ms |

The person waits the same ~3.5 s and the address arrives 1 472–1 577 ms later, in exchange for a
first answer that costs 0.14–0.15 s instead of 1.5 s once the address is there. `start -> first data`
grows by 82–196 ms, because the warm-up is one more read of the same document. The wait is not
removed, only moved — and moved to a place where nothing is drawn yet: `madarch start`'s own probe
waits for the listener's answer before it prints its address (`src/product/daemon.ts`), and the
foreground `serve` prints nothing but the address line until a read happens.

### Where a cold first read's 1.5 s goes

- **SQL: 109–118 ms over 121–123 statements**, from PostgreSQL's own statement log
  (`log_min_duration_statement = 0` on the measurement store; a statement of the extended protocol is
  counted once, at its execute, not at its parse and its bind). The five largest are 28–30, 19–21,
  16–19, 11–13 and 6–8 ms, so nothing here is one slow query. These statements run in the read worker,
  whose spans the server's trace does not hold.
- **The read worker's own first answer: about 1.4 s.** The read is answered in a worker the server
  opens on the first read and keeps in a pool afterwards (`src/render/read-worker.ts`,
  `src/graph/read-worker.ts`). A probe on a clean start of the same product places that cost: a
  *trivial* document (`query Probe { bootstrap { language } }`) as the very first read took 1 533 ms
  (40 bytes), and the page's own document read straight after took 157 ms, then 142 ms. The unspanned
  remainder of the 1 497–1 553 ms first read is that worker's own start — its process, the modules it
  imports, its connection pool (`warmOwner`, two sessions) and its empty caches — not the page's data.
- **The server's own spans around the request**, from its trace file: `store.prepare`/`net.fetch`
  94–116 ms, `db.transaction` 7–9 ms, `db.connect` 6–8 ms, `graph.startup.read` 4–7 ms, `fs.read` 2 ms.
  This is an excerpt with nesting in it, not a total: the read itself runs in the worker, so its
  `db.query` and `fs.read` spans do not reach the server's `traces/` file, and no span total for the
  read is stated here.
- **The second identical read costs 137–146 ms**: 22–24 statements over the store's own tables,
  87–92 ms. It reads the page's rows again and is cheaper only because the worker is warm — its
  process, its connection pool and the page's derived schema and templates are already there (below).

### PostgreSQL shared buffers and the application caches

Per read, the deltas of `pg_stat_database` and `pg_statio_user_tables` of the store:

| Read | db blks_hit | db blks_read | heap hit / read | index hit / read |
| --- | --- | --- | --- | --- |
| cold start, first read (runs 1–3) | 54 264–54 432 | 1 570–1 648 | 14 528–14 548 / 224–228 | 24 878–24 879 / 311–312 |
| cold start, second read (runs 1–3) | 4 602 | 0 | 0 / 0 † | 0 / 0 † |
| after the warm-up, the client's first read (runs 1–3) | 4 561 | 41 | 0 / 0 † | 0 / 0 † |

† The statistics of a backend that has not flushed yet, not a count of what the read touched (below).

The cold first read answers 97.1–97.2 % of its blocks from shared buffers
(`54 264 / (54 264 + 1 570)`); its 1 570–1 648 block reads are 12–13 MB. The two warm rows are not a
figure for the read: the second identical read runs its 22–24 statements over the store's tables and
reads the page's rows again, and the `4 602` and `4 561` buffer hits belong to the system catalogue
of the connection that was sampled, not to the page.

Why the warm rows show nothing. In PostgreSQL 15–18 a backend flushes its per-backend statistics at
most once per `PGSTAT_MIN_INTERVAL` (500 ms) — `pgstat_report_stat()` returns early while that
interval is open — unless the backend closes or `pg_stat_force_next_flush()` is called. The warm read
answers in about 140 ms on a connection the worker's pool keeps open, so at the moment the counters
were sampled that backend's delta for the page's tables was still unflushed, and `0 / 0` records the
sampling, not the read. The cold first read is not affected because it lasts 1 497–1 553 ms: two or
more flush intervals elapse inside it, so its counters reach the statistics view before the sample.
The honest reading of this table is therefore the cold first read's line and the buffer totals of the
others; a per-read delta of the page's tables would need a forced flush or a pause of more than
500 ms between the read and the sample, and this measurement took neither.

A first read does fill the worker's application caches, and the next read is answered with them warm.
In the worker, `src/graph/graphql-execute.ts` holds three, all keyed by the catalogue's own revision
read inside the page's snapshot:

- `models` — the derived model of one publication (schema and SDL), four held (`MODELS_HELD`);
- `schemas` — a built `GraphQLSchema` per SDL;
- `templateCache` — the page templates per publication, four held.

`src/graph/read-worker.ts` adds the worker's own connection pool (`warmOwner`, two sessions, reused
across reads); it saves the connect, not the read — every document still builds its own read context
and runs its own SQL over the store's tables. None of these holds the rows a page reads: that part is
the SQL above. The caches are warmed by the first read of *any* document, the trivial probe included
— it goes through the same `executeGraphql`, so `modelOf` derives and holds the model and its schema
and `templatesFor` reads and holds the templates — which is what the probe's 1 533 ms bought and why
the page document straight after it cost 157 ms.

### A fresh product: the first read that publishes the catalogue (two runs)

A second product of the same bench (`madarch init --template everything`, the same three-file
repository linked), whose store did not exist when the run began. Both runs used the default
30 000 ms read deadline:

| Run | start→ready | ready→first answer | first read | second identical read | start→first data |
| --- | --- | --- | --- | --- | --- |
| 1 | 3 951 ms | 4 276 ms | 4 276 ms | 227 ms | 8 228 ms |
| 2 | 3 872 ms | 3 983 ms | 3 983 ms | 195 ms | 7 855 ms |

- The publishing read costs 17.5–21.9 times the steady-state read of the same document (195–227 ms
  here) and 2.6–2.8 times the cold first read of the published path (1 497–1 553 ms here).
- It fits the default 30 000 ms read deadline with about seven times the headroom, and both runs
  answered 200; the deadline did not cut it.
- The store's PostgreSQL server is created during `start -> ready`, not inside that read: `madarch
  serve` calls `requestStorePreparation` before it spawns the `--role api` child and before it prints
  the address line (`src/product/cli.ts:672-676`). The statement log of those two runs therefore
  carries no figure for the publishing read: `log_min_duration_statement` is set on a store whose
  cluster did not exist when the run began, so the read that follows is answered by a server started
  without the GUC. The block counters of the publishing read are not separated from the store's own
  preparation for the same reason, and no number for them is stated.
- Both runs also show where the store's own start lands: `start -> ready` on a fresh product is
  3 872–3 951 ms against 1 921–1 951 ms on the published one, so the product's first store costs about
  2 s before anything is read — the phase the previous point places the cluster in.

### Why a warm-up before ready is not the answer

A warm-up of the same read before `ready` moves the numbers, not the wait: it is measured above, not
projected. The owner's path pays the read worker's own first answer once whether or not it is warmed;
warmed before the address, the person sees the address 1.5–1.6 s later and the data at about the same
moment, 82–196 ms worse because the warm-up is one more read. A first answer of 0.14 s on a page that
has just been opened buys nothing a person can notice, and a readiness that arrives later is what the
daemon's own start probe and every script waiting on the address line pay.

### The thresholds these numbers justify, and the evidence for keeping them

Guard rails, not targets, and nothing in the code enforces them. They stand as the earlier record of
this change set them, because they are there for the slowest machine that runs the path, and this
measurement makes the path faster than the one they were derived from:

| Rail | Measured here | The same path on the amd64 4 vCPU / 8 GiB box (earlier record, base `235f6c367`) | Rail | Headroom here |
| --- | --- | --- | --- | --- |
| `start -> ready` | 1 921–1 951 ms | 14 246–16 126 ms | ≤ 30 000 ms | 15.4× |
| `ready -> first answer` after a clean start with a published catalogue | 1 497–1 553 ms | 11 228–11 673 ms | ≤ 20 000 ms | 12.9× |
| a second identical read in the same process | 137–146 ms | 995–1 376 ms | ≤ 3 000 ms | 20.5× |
| `start -> first data` | 3 446–3 487 ms | 25 525–27 779 ms | ≤ 40 000 ms | 11.5× |
| a fresh product's first read, which publishes the catalogue | 3 983–4 276 ms | 32 499 ms | ≤ 60 000 ms | 14.0× |

Three conclusions follow from the two columns:

- **A warm-up is inside every rail.** Warmed, `start -> ready` is 3 423–3 498 ms and
  `start -> first data` 3 569–3 642 ms, well under the rails. The rails do not decide the question; the
  path does, and the path is the same either way.
- **The rails stay where they are.** Tightening them to a multiple of this box's 1.9 s readiness would
  refuse a healthy path on the box the earlier record measured, where the same path is 14–16 s.
- **No read-deadline change is justified by this measurement.** The earlier record saw a fresh
  product's publishing read take 32 499 ms on that box and the default 30 000 ms deadline refuse the
  page; here the same read costs 3 983–4 276 ms. The headroom the slower machine needs is held by the
  `≤ 60 000 ms` rail, not by the deadline, and the default 30 000 ms deadline stays where it is
  because this measurement, on a faster machine, does not reproduce the overrun and does not separate
  the machine from the base. No threshold moves.

### An open page sees accepted changes while the fill runs

The fill was pressed (`plugins-only`, `code.repository`, `code.directory`, `code.file`) on the
published product while a reader asked the navigation query every 250 ms; the whole command ran
inside `scripts/plugin-sandbox-cgroup.sh` (the box gives madarch no cgroup of its own, so a fill
outside that wrapper is refused by `src/plugin/sandbox-probe.ts`: *plugins cannot be isolated on this
machine*; the product's isolation switches were left untouched).

- `POST /api/fill-plan` answered 200 and `POST /api/fill-selected` answered 202; the run
  `fill-20261202T055654476Z` walked 13 795 ms and ended `succeeded`, and its own counts name 3 files
  and 1 folder. The page's answers then held 1 `code.repository`, 1 `code.directory`, 3 `code.file`
  and 1 `code.commit`.
- 27 reads ran during the press and the run, and none failed: 150–607 ms each, median 408 ms.
- The new entities were visible in answers whose run state was still `running`, per ADR 0039 item 24:
  the `code.repository` at 5.56 s after the press, `code.commit` at 7.54 s, `code.directory` at 8.95 s
  and the three `code.file` at 10.29 s, while the run's own record ends at 13.79 s and the reader's
  poll answered `done` at 16.18 s.
- The reads were not blocked by the running fill: the slowest of the 27 (607 ms) came 11.7 s into the
  run, between reads of 516 ms and 505 ms.

## Preserved contracts

None.

## Coverage

None.

## Where it is seen

Kind: internal
Place: the first answer of a product's wiki after a clean start, and a fresh product's first read that publishes its catalogue
Reason: the numbers live in a start's own records (the address line, the server's span trace under the store's `traces/`, PostgreSQL's statement log) and in the shared-buffer counters of the store's database, not on a page.

1. Start a product's wiki with `madarch serve --product ./product --port 8641 --no-open`, measure from the spawn to the address line, then `POST http://127.0.0.1:8641/graphql` with the wiki app's bootstrap document twice with identical parameters, and read `pg_stat_database` and `pg_statio_user_tables` between and after the two reads.
2. On a product whose catalogue is already published, the first answer is 1.50–1.55 s on this box and the second is 0.14 s.
3. The same start with that document warmed to a finish before the address line answers the first read in 0.14–0.15 s, but the address arrives 1.5–1.6 s later and the first data 82–196 ms later than without the warm-up.
4. On a fresh product, the first answer publishes the catalogue and costs 4.0–4.3 s here, inside the default 30 s read deadline.
5. A trivial document read first shows where the cold first answer's seconds go: the probe takes 1 533 ms and the page document straight after it 157 ms.

## Blocking questions

None.

## DONE WHEN

Three measured clean starts of the published-catalogue path and three of the same path with the first
read actually warmed before `ready` are recorded side by side with their timelines, the first read's
breakdown states how far it reaches and where it stops, the shared-buffer and application-cache
figures are recorded, the visibility check and the decision are here, and no product code changes.
