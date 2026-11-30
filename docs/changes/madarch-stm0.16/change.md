# A page reads again when the store commits, not on a timer

Change: madarch-stm0.16
Base: 85a46b5eb6c2ebfedd9ccdea4c3343b4d83fb5b0
Tasks: madarch-stm0.16
Kind: no-behavior

## Intent

ALX-2181, the second of the three PRs of ALX-2178. The wiki's pages learned about a fill the way a reader watches a
clock: a page that showed a run asked `/api/status` and `/api/fill-runs` once a second, the server answered by reading
the store, and only that read produced the change-stream notice the page then acted on. The measurement the stage
carries (9:56 fail, 4 989 HTTP requests, 204 % CPU, 2.3 GB RAM) is that loop.

- **The writer raises the wake.** `publishGraphDrafts` — the one graph writer — raises a PostgreSQL notification inside
  the transaction it publishes in (`src/graph/change-notifications.ts`), so it is delivered on commit and discarded on
  rollback. The payload names only the scopes the publication touched: `catalogue` (a `manifest.` declaration, from
  which the schema and the navigation derive), `run` (the fill's orchestration kinds) and `fact` (everything else the
  product declares). A burst of commits is collected and handed over once, with the union of its scopes.
- **The api process listens, and no page opens a database.** A `KnowledgeProduct` opens one `LISTEN` connection when the
  first page's stream asks it to, follows its fill state on each wake, and closes the connection with the product. The
  change stream carries the notice; the stream itself opens no connection.
- **A notice says what moved.** `ChangeNotice` gains `catalogue`, `fact` and `run` revisions. The stream's opening
  notice answers all three, so a reader that reconnected compares what it holds with what the store stands at and reads
  only the scopes that moved. The client keeps the last revision it read per scope and derives `moved` itself.
- **A page reads only what it shows.** The frame reloads its bootstrap for a catalogue notice, its counts and — when
  the page shows one of the named kinds — its page for a fact notice, and the page that shows runs for a run notice.
  The run page and the frame's indicator stop polling: the elapsed line ticks from the page's own clock, and a commit is
  what reads the run again.
- **One read in flight, one repeat behind it.** A command read asked to read again while it is reading no longer
  aborts its request and starts a second one: it marks one repeat, and the repeat starts when the read answers.
- **The schema is derived once per catalogue.** `executeGraphql` reads the published manifest together with the
  publication's own fingerprint in the page's snapshot and caches the derived model (published catalogue, 181k-token
  SDL, built schema) by `(fingerprint, generator version)`. A hit never builds the SDL; a fact revision never touches
  it. The templates, which the fingerprint covers, are cached by the same key.
- **The read workers are a pool.** `src/render/read-worker.ts` holds at most four warm workers (`MAX_READ_WORKERS`), a
  request waits for a slot under its own deadline, a worker that failed or timed out is terminated and gives its slot
  to the next request, and a warm worker keeps its database owner across messages (`OWNER_CONNECTIONS = 2`) instead of
  opening and closing a pool per read.

## Rationale

Kind `no-behavior`: no capability's words move. The change stream is still a signal and never an answer, the graph
still has one writer and one storage layer, a page's GraphQL operation is still one read-only snapshot with the same
depth, alias, cost, deadline and response bounds, and the fill's run fence is untouched. What changes is where the
signal is born and how much a reader derives from it: the store's own commit path instead of a client's timer, and one
catalogue revision instead of a full SDL per query.

The notification carries scopes and not data on purpose. Everything a page needs is read from the graph in the page's
own snapshot; a payload that carried counts would be a second source of truth, and a payload that carried a revision
would be read outside the snapshot it describes. The listening process derives the revision from the store after the
wake, so a late or coalesced wake can only make a reader read again, never read less.

## Out of scope

- The compact `graph_schema` of the two MCP surfaces, the typed `submit_result`, the budget pause and the
  `agent-usage` graph kind: they are PR 1 (madarch-stm0.15) and its parallel streams.
- The trace aggregation and retention of PR 3 (madarch-stm0.17).
- The live acceptance on a built binary with Chromium and a metered model (ALX-2183), and any paid model call.
- A change of the fill's own queue or run fence, and any new store table or event log: none is added.

## Preserved contracts

- product-wiki/live: a page that is open follows its product and reads again when the product moves; the wake is now the store's commit instead of a client's timer, and a page whose data did not move reads nothing.
- product-wiki/serve: serving reads the product and changes nothing in it; the one connection the change watch opens only listens.
- product-wiki/result: a page that cannot be read says what is missing and where it is looked for; the prepared schema and the read pool add no fallback to a smaller answer.
- graph-queries/as-of: every answer is for one time on both axes — a page's operation is still one snapshot, and the manifest it derives its schema from is read in that same snapshot.

## Coverage

- product-wiki/live: static, test, review
- product-wiki/serve: static, test, review
- product-wiki/result: static, test, review
- graph-queries/as-of: static, test, review

## Where it is seen

Kind: internal
Place: an open wiki page during a fill (`/p/run?run=…` and the top bar's indicator), and the server's own request log
Reason: the reader sees the same page move; nothing asks the server on a timer, so a page's requests follow the store's commits instead of a clock and the run's elapsed line is drawn locally.
1. A person opens a product's run page while a fill writes: the progress rows and the badge move as each unit commits,
   and the elapsed line ticks without a request.
2. A person leaves another page open: the page reads again when a fact of a kind it shows is published, and stays quiet
   while the fill writes kinds it does not show.
3. A person's browser loses the stream and comes back: the opening notice names the revisions, and the page reads only
   the scopes that moved while it was away.

## Blocking questions

None.

## DONE WHEN

- A publication of any kind raises exactly one notification, delivered after commit and never after a rollback, and a
  burst of publications is handed to the listener once.
- An open page's run reads happen on committed run publications; no periodic request to `/api/status` or
  `/api/fill-runs` stands while a fill runs.
- A command read makes at most one request at a time per key and at most one repeat behind it.
- A second operation at an unchanged catalogue revision derives no SDL, and a fact publication rebuilds nothing.
- The read pool holds at most `MAX_READ_WORKERS` live workers; a request that waits for a slot still answers or fails
  by its own deadline.
