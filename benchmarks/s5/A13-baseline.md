# A13-baseline: S5 baseline on `origin/main` (`d5ee731e790324101f395715d9b68c715ae868cb`)

- **Issue:** `ALX-4713` (sub-issue of `ALX-4682`, preparatory S5 baseline outside A8–A12 critical path)
- **Base `main` SHA (read-only, untouched):** `d5ee731e790324101f395715d9b68c715ae868cb`
- **Box branch (local, no push, no PR):** `worker/alx-4682-a13-baseline` (`23d676cf9f47f76f2c55930f74be2a9476043291`)
- **Environment / Box:** `alx-4682-a13` (`agent-linux-02`, 4 vCPU, 8 GiB RAM / 7935 MiB guest, 24 GiB disk, image `madarch-4`, Bun `1.4.5`)
- **PostgreSQL version:** `PostgreSQL 18.6 on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit` (project-pinned binary `/home/madarch/madarch/tools/postgresql/18.6.1/bin`, no extensions installed)
- **Dataset seed:** `4672` (`960,000` logical vertices, `1,920,000` logical edges)
- **Dataset SHA-256 digest:** `a25b98651f4bfb5a43b6556d8a69f4550ff5c37241bae05ebf275ff455139f32`
- **Quantile method:** `nearest-rank`
- **Warmup / Measured / Series / Concurrency / Pool:** `20` / `200` / `3` / `[1, 8]` / `max=8`
- **Zero edits to `src/`:** confirmed (`git diff --stat main..HEAD` touches only `benchmarks/s5/`)

## 1. Isolation & Disposable Cluster Verification

- **Cluster data dir:** `/work/s5-pg/data` (owned by user `madarch`, initialized via `initdb --auth=trust --encoding=UTF8 --locale=C`, data page checksums enabled)
- **Transport:** Unix socket ONLY (`/work/s5-pg/sock/.s.PGSQL.55472`), `listen_addresses = ''` — zero TCP PostgreSQL ports listening (verified via `ss -tlnp`)
- **Role / Databases:** dedicated non-superuser role `s5_bench`; two empty databases created: `baseline` (loaded & measured here) and `candidate` (reserved empty for A13)
- **Ambient env check before run:** zero `DATABASE_URL`, `PG*`, `POSTGRES*`, or `MADARCH*` variables present
- **Test marker:** `MADARCH_S5_TEST_CLUSTER=disposable-local-s5-v1` required before opening any connection
- **Live CLI refusal checks (all 9 exited non-zero before connecting):**
  1. `missing-marker` -> `S5_ISOLATION_REFUSED [MISSING_MARKER]`
  2. `ambient-database-url` -> `S5_ISOLATION_REFUSED [AMBIENT_DB_ENV]`
  3. `ambient-pghost` -> `S5_ISOLATION_REFUSED [AMBIENT_DB_ENV]`
  4. `unknown-db` (`postgres`) -> `S5_ISOLATION_REFUSED [UNKNOWN_DATABASE]`
  5. `port-7823` -> `S5_ISOLATION_REFUSED [FORBIDDEN_PORT]`
  6. `port-5432` -> `S5_ISOLATION_REFUSED [FORBIDDEN_PORT]`
  7. `unapproved-socket` (`/var/run/postgresql`) -> `S5_ISOLATION_REFUSED [UNAPPROVED_SOCKET]`
  8. `shared-host` (`192.168.0.25`) -> `S5_ISOLATION_REFUSED [SHARED_CONFIG]`
  9. `root-role` (`postgres`) -> `S5_ISOLATION_REFUSED [FORBIDDEN_ROLE]`
- **Unit tests (`bun test --config=/dev/null benchmarks/s5/isolation.test.ts benchmarks/s5/generator.test.ts`):** `11 pass, 0 fail` (8,257 assertions)

## 2. PostgreSQL Settings & Resource Budgets

| Setting | Value |
|---|---|
| `checkpoint_completion_target` | `0.9` |
| `default_transaction_isolation` | `read committed` |
| `effective_cache_size` | `262144` |
| `fsync` | `on` |
| `full_page_writes` | `on` |
| `jit` | `on` |
| `listen_addresses` | `` |
| `maintenance_work_mem` | `262144` |
| `max_connections` | `32` |
| `max_wal_size` | `1024` |
| `port` | `55472` |
| `random_page_cost` | `4` |
| `shared_buffers` | `65536` |
| `synchronous_commit` | `on` |
| `wal_buffers` | `2048` |
| `work_mem` | `16384` |
| `pool_max` | `8` |
| `statement_timeout` | `60000 ms` |
| `connectionTimeoutMillis` | `30000 ms` |

## 3. Dataset Logical Verification, Determinism & Sizes

`benchmarks/s5/generator.ts` is zero-dependency (only `node:crypto`), portable to `kernel-v2` without importing `src/`.
Full-scale `verify-determinism --seed 4672 --vertices 960000 --edges 1920000` twice produced identical SHA-256:
`a25b98651f4bfb5a43b6556d8a69f4550ff5c37241bae05ebf275ff455139f32`.

| Metric | Expected | Verified in `baseline` |
|---|---:|---:|
| Logical vertices (`s5.node`) | 960000 | 960000 |
| Scope 0 vertices | 480000 | 480000 |
| Scope 1 vertices | 480000 | 480000 |
| Logical edges (`s5.link`) | 1920000 | 1920000 |
| Base mutable facts (`$exists` + `title` on vertices, `$exists` on edges) | 3840000 | 3840000 (+ 960000 immutable key `name` = 4800000 Author A asserts) |
| Dual-author facts (Author B asserts, 10.00%) | 384000 | 384000 |
| Author A retractions (50.00% of dual-author = 5.00% of base) | 192000 | 192000 |
| Bootstrap plugin assertions | 4 | 4 |
| Total assertions (pre-measurement) | 5376004 | 5376004 |
| Total assertions (post-measurement, +1,321 batches × 100) | 5508104 | 5508104 |

- **Semantic verification:** `loadAssertions` on vertex `0` (dual-author + retracted by A) confirmed active before retraction (`sliceAfterB` / `afterAuthorB`) and still active after retraction (`currentValidAt` / `afterRetractA`) with `source = sourceB` surviving and `retract` rows preserved.
- **Recorded cutoffs captured during load:**
  - `afterAuthorA`: `recorded_sequence=4800004`, `recorded_at=2026-12-19 15:05:47.047058+01`
  - `afterAuthorB`: `recorded_sequence=5184004`, `recorded_at=2026-12-19 15:15:36.690616+01`
  - `afterRetractA`: `recorded_sequence=5376004`, `recorded_at=2026-12-19 15:15:54.791692+01`

### Database & Table Sizes (post-`ANALYZE`, pre-measurement)

- **Database size pre-measure (after `CHECKPOINT`):** `8,310,022,671` bytes (`7.739 GiB`)
- **Database size post-measure:** `8,570,771,135` bytes (`7.982 GiB`, `+248.7 MiB` from 1,321 committed `batch_100_with_retract` transactions)
- **Disk headroom on box:** `8.2 GiB` free (`64%` used of `23 GiB` root fs)
- **Total public indexes:** `347` (full definitions stored in `benchmarks/s5/artifacts/A13-baseline-load-manifest.json`)
- **Total public trigger `(table, name)` entries:** `1278` (1,278 non-internal user triggers verified enabled before and after bulk load)

| Table | Total (MiB) | Heap/TOAST (MiB) | Indexes (MiB) | Est. Rows |
|---|---:|---:|---:|---:|
| `edge` | 4973.5 | 1884.1 | 3089.4 | 21,217,240 |
| `node` | 1165.4 | 583.4 | 582.0 | 6,335,275 |
| `assertion` | 917.6 | 477.7 | 439.9 | 5,375,413 |
| `assertion_vertex_subject` | 270.1 | 134.3 | 135.8 | 3,168,004 |
| `assertion_edge_subject` | 207.3 | 93.6 | 113.7 | 2,208,000 |
| `a_af45d13e0c7ccff17d83d22aa66dd455` | 134.8 | 89.5 | 45.3 | 2,112,000 |
| `a_23e456e0562ff8d2fb46bb2b2f9e0233` | 97.4 | 47.9 | 49.5 | 960,000 |
| `a_77e41141da82440fe489e894718ad50d` | 75.4 | 52.7 | 22.6 | 1,056,000 |
| `a_179d06592196db9577f5ac0da93cac71` | 67.7 | 45.0 | 22.6 | 1,056,000 |
| `context` | 0.1 | 0.0 | 0.0 | 1 |

### Load / Rebuild Time & Memory

- **Streaming `COPY` bulk load (`fast-copy-load.ts`, full 960k/1.92M):** `1197663.922 ms` (`19.96 min`)
- **Loader process RSS (at end / peak logged):** `179.4 MiB` end / `253 MiB` peak (during `copy_phase_b`)
- **Note on trigger-by-trigger load cost observed on 1% pilot (`9,600 / 19,200`):** `95 s` total (`52.0 s` vertices + A asserts, `28.9 s` edges + A asserts, `8.3 s` dual B, `4.3 s` retracts, `1.6 s` `ANALYZE`), projecting to `~2.6 h` at 100×. Therefore the initial synthetic seed uses `fast-copy-load.ts` (PK/UNIQUE/FK/indexes rebuilt, all 1,278 user triggers re-enabled and verified, `ANALYZE` executed). **All benchmark measurements (including every `batch_100_with_retract` write) execute with 100% of `main` triggers, constraints, and indexes enabled.**

| Load Phase | Elapsed (ms) |
|---|---:|
| `prepareSchema` | 2855.451 |
| `drop_indexes_and_disable_triggers` | 2540.521 |
| `copy_phase_a` | 589602.854 |
| `copy_phase_b` | 18057.756 |
| `copy_phase_r` | 8283.482 |
| `rebuild_constraints_indexes_triggers` | 496388.458 |
| `analyze` | 6500.044 |
| `verify_counts_and_semantics` | 71418.457 |
| `dataset_digest` | 1023.720 |

## 4. Key Indexes on Core Tables

| Table | Index | Definition |
|---|---|---|
| `assertion` | `assertion_pkey` | `CREATE UNIQUE INDEX assertion_pkey ON public.assertion USING btree (assertion_id)` |
| `assertion` | `assertion_recorded_sequence_key` | `CREATE UNIQUE INDEX assertion_recorded_sequence_key ON public.assertion USING btree (recorded_sequence)` |
| `assertion` | `assertion_retraction_slot` | `CREATE INDEX assertion_retraction_slot ON public.assertion USING btree (property, context_id) WHERE (operation = 'retract'::text)` |
| `assertion` | `assertion_slot` | `CREATE INDEX assertion_slot ON public.assertion USING btree (property, context_id, recorded_sequence)` |
| `assertion_edge_subject` | `assertion_edge_lookup` | `CREATE INDEX assertion_edge_lookup ON public.assertion_edge_subject USING btree (edge_id, assertion_id)` |
| `assertion_edge_subject` | `assertion_edge_subject_pkey` | `CREATE UNIQUE INDEX assertion_edge_subject_pkey ON public.assertion_edge_subject USING btree (assertion_id)` |
| `assertion_vertex_subject` | `assertion_vertex_subject_pkey` | `CREATE UNIQUE INDEX assertion_vertex_subject_pkey ON public.assertion_vertex_subject USING btree (assertion_id)` |
| `assertion_vertex_subject` | `assertion_vertex_subject_subject_edge_id_key` | `CREATE UNIQUE INDEX assertion_vertex_subject_subject_edge_id_key ON public.assertion_vertex_subject USING btree (subject_edge_id)` |
| `edge` | `edge_from` | `CREATE INDEX edge_from ON public.edge USING btree (from_node, entity_id)` |
| `edge` | `edge_once` | `CREATE UNIQUE INDEX edge_once ON public.edge USING btree (entity_id, from_node, to_node, discriminator, context_id)` |
| `edge` | `edge_pkey` | `CREATE UNIQUE INDEX edge_pkey ON public.edge USING btree (id)` |
| `edge` | `edge_support_edge` | `CREATE INDEX edge_support_edge ON public.edge USING btree (support_edge_id) WHERE (support_edge_id IS NOT NULL)` |
| `edge` | `edge_to` | `CREATE INDEX edge_to ON public.edge USING btree (to_node, entity_id)` |
| `edge` | `edge_uid_key` | `CREATE UNIQUE INDEX edge_uid_key ON public.edge USING btree (uid)` |
| `node` | `node_entity` | `CREATE INDEX node_entity ON public.node USING btree (entity_id, id)` |
| `node` | `node_entity_key_hash` | `CREATE INDEX node_entity_key_hash ON public.node USING btree (entity_id, jsonb_hash_extended(key, (0)::bigint))` |
| `node` | `node_pkey` | `CREATE UNIQUE INDEX node_pkey ON public.node USING btree (id)` |
| `node` | `node_uid_key` | `CREATE UNIQUE INDEX node_uid_key ON public.node USING btree (uid)` |

## 5. Baseline Metrics (`main` `d5ee731e7`)

### 5.1 Cold First Call per Profile (before warmup)

| Profile | Latency (ms) | SQL Calls | Rows | Error |
|---|---:|---:|---:|---|
| `uid_read` | 60.322 | 4 | 2 | none |
| `neighbors_page_50` | 367.936 | 4 | 50 | none |
| `two_hop_path` | 302.205 | 3 | 50 | none |
| `historical_slice` | 32.326 | 4 | 2 | none |
| `batch_100_with_retract` | 2115.268 | 11 | 100 | none |

### 5.2 Constant-Query Page Size Check (`5` vs `50` neighbors)

- **Page size 5:** `sql=4`, `rows=5`, `latency=305.183 ms`
- **Page size 50:** `sql=4`, `rows=50`, `latency=68.387 ms`
- **`EXPLAIN (FORMAT JSON)` shape identical (`samePlanShape`):** `True` (full plans in `A13-baseline-summary.json`)

### 5.3 Aggregated Groups (Median of 3 Series — A13 Comparison Baseline)

| Profile | Concurrency | Median p50 (ms) | Median p95 (ms) | Median p99 (ms) | Median req/s | Avg SQL | Errors | Timeouts | Series p95 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `uid_read` | 1 | 14.254 | 21.691 | 28.474 | 66.038 | 4 | 0 | 0 | [31.682, 21.691, 18.129] |
| `uid_read` | 8 | 32.038 | 63.98 | 95.445 | 225.44 | 4 | 0 | 0 | [63.98, 187.905, 38.727] |
| `neighbors_page_50` | 1 | 94.588 | 133.318 | 166.22 | 10.173 | 4 | 0 | 0 | [691.887, 127.158, 133.318] |
| `neighbors_page_50` | 8 | 229.879 | 343.181 | 380.847 | 33.52 | 4 | 0 | 0 | [479.365, 309.574, 343.181] |
| `two_hop_path` | 1 | 55.234 | 87.388 | 104.117 | 17.193 | 3 | 0 | 0 | [398.191, 87.388, 76.381] |
| `two_hop_path` | 8 | 146.722 | 199.726 | 236.969 | 52.4 | 3 | 0 | 0 | [298.341, 199.726, 186.878] |
| `historical_slice` | 1 | 13.655 | 21.366 | 24.431 | 68.478 | 4 | 0 | 0 | [74.874, 15.737, 21.366] |
| `historical_slice` | 8 | 36.314 | 54.257 | 70.856 | 210.03 | 4 | 0 | 0 | [80.358, 54.257, 45.093] |
| `batch_100_with_retract` | 1 | 1350.011 | 1593.503 | 1671.868 | 0.737 | 11 | 0 | 0 | [2425.062, 1432.876, 1593.503] |
| `batch_100_with_retract` | 8 | 10065.09 | 17487.267 | 17842.26 | 0.657 | 11 | 0 | 0 | [17487.267, 20855.898, 11913.143] |

- **Benchmark harness process RSS:** `150.7 MiB`
- **Observation on `batch_100_with_retract` concurrency 8:** `main`'s `acquireGraphWriteLock` (`pg_advisory_xact_lock(739251902)`) serializes concurrent writers, so c8 keeps throughput similar to c1 (~`0.66–0.78 req/s`) while queue wait raises latency to ~`10–21 s` p95.

### 5.4 Full 30-Slot Interleaved Run Table (repeat exact order in A13)

| Order | Series | Conc | Profile | Count | Err | TO | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | req/s | SQL (min/avg/max) |
|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | 1 | 1 | `uid_read` | 200 | 0 | 0 | 17.387 | 31.682 | 41.641 | 68.665 | 51.81 | 4/4/4 |
| 2 | 1 | 8 | `uid_read` | 200 | 0 | 0 | 32.038 | 63.98 | 95.445 | 102.523 | 225.44 | 4/4/4 |
| 3 | 1 | 1 | `neighbors_page_50` | 200 | 0 | 0 | 351.488 | 691.887 | 2328.831 | 3229.852 | 2.406 | 4/4/4 |
| 4 | 1 | 8 | `neighbors_page_50` | 200 | 0 | 0 | 294.368 | 479.365 | 516.278 | 553.447 | 25.866 | 4/4/4 |
| 5 | 1 | 1 | `two_hop_path` | 200 | 0 | 0 | 211.201 | 398.191 | 501.049 | 701.406 | 4.458 | 3/3/3 |
| 6 | 1 | 8 | `two_hop_path` | 200 | 0 | 0 | 177.073 | 298.341 | 329.825 | 334.405 | 41.965 | 3/3/3 |
| 7 | 1 | 1 | `historical_slice` | 200 | 0 | 0 | 38.398 | 74.874 | 94.022 | 108.751 | 23.954 | 4/4/4 |
| 8 | 1 | 8 | `historical_slice` | 200 | 0 | 0 | 45.727 | 80.358 | 88.029 | 96.504 | 157.265 | 4/4/4 |
| 9 | 1 | 1 | `batch_100_with_retract` | 200 | 0 | 0 | 1555.623 | 2425.062 | 2801.587 | 3052.854 | 0.608 | 11/11/11 |
| 10 | 1 | 8 | `batch_100_with_retract` | 200 | 0 | 0 | 15340.217 | 17487.267 | 17842.26 | 18583.345 | 0.536 | 11/11/11 |
| 11 | 2 | 8 | `uid_read` | 200 | 0 | 0 | 89.048 | 187.905 | 248.816 | 249.068 | 81.846 | 4/4/4 |
| 12 | 2 | 1 | `uid_read` | 200 | 0 | 0 | 14.228 | 21.691 | 28.474 | 34.043 | 66.038 | 4/4/4 |
| 13 | 2 | 8 | `batch_100_with_retract` | 200 | 0 | 0 | 9942.363 | 20855.898 | 22109.032 | 23284.313 | 0.657 | 11/11/11 |
| 14 | 2 | 1 | `batch_100_with_retract` | 200 | 0 | 0 | 1150.612 | 1432.876 | 1517.569 | 1843.949 | 0.85 | 11/11/11 |
| 15 | 2 | 8 | `historical_slice` | 200 | 0 | 0 | 36.314 | 54.257 | 70.856 | 83.224 | 210.03 | 4/4/4 |
| 16 | 2 | 1 | `historical_slice` | 200 | 0 | 0 | 11.381 | 15.737 | 18.263 | 25.201 | 83.288 | 4/4/4 |
| 17 | 2 | 8 | `two_hop_path` | 200 | 0 | 0 | 146.722 | 199.726 | 236.969 | 298.611 | 52.4 | 3/3/3 |
| 18 | 2 | 1 | `two_hop_path` | 200 | 0 | 0 | 55.234 | 87.388 | 104.117 | 129.55 | 17.193 | 3/3/3 |
| 19 | 2 | 8 | `neighbors_page_50` | 200 | 0 | 0 | 213.126 | 309.574 | 375.088 | 436.265 | 36.754 | 4/4/4 |
| 20 | 2 | 1 | `neighbors_page_50` | 200 | 0 | 0 | 84.404 | 127.158 | 153.434 | 172.377 | 11.175 | 4/4/4 |
| 21 | 3 | 1 | `two_hop_path` | 200 | 0 | 0 | 53.603 | 76.381 | 95.307 | 203.533 | 17.716 | 3/3/3 |
| 22 | 3 | 8 | `two_hop_path` | 200 | 0 | 0 | 125.08 | 186.878 | 211.983 | 264.287 | 61.919 | 3/3/3 |
| 23 | 3 | 1 | `historical_slice` | 200 | 0 | 0 | 13.655 | 21.366 | 24.431 | 29.621 | 68.478 | 4/4/4 |
| 24 | 3 | 8 | `historical_slice` | 200 | 0 | 0 | 29.397 | 45.093 | 50.422 | 61.381 | 259.226 | 4/4/4 |
| 25 | 3 | 1 | `batch_100_with_retract` | 200 | 0 | 0 | 1350.011 | 1593.503 | 1671.868 | 1849.663 | 0.737 | 11/11/11 |
| 26 | 3 | 8 | `batch_100_with_retract` | 200 | 0 | 0 | 10065.09 | 11913.143 | 12182.326 | 12258.321 | 0.781 | 11/11/11 |
| 27 | 3 | 1 | `uid_read` | 200 | 0 | 0 | 14.254 | 18.129 | 22.225 | 44.52 | 67.376 | 4/4/4 |
| 28 | 3 | 8 | `uid_read` | 200 | 0 | 0 | 27.463 | 38.727 | 44.198 | 54.826 | 287.145 | 4/4/4 |
| 29 | 3 | 1 | `neighbors_page_50` | 200 | 0 | 0 | 94.588 | 133.318 | 166.22 | 213.842 | 10.173 | 4/4/4 |
| 30 | 3 | 8 | `neighbors_page_50` | 200 | 0 | 0 | 229.879 | 343.181 | 380.847 | 408.126 | 33.52 | 4/4/4 |

## 6. LOC Control Check on `main` (`d5ee731e790324101f395715d9b68c715ae868cb`)

Verified via `git ls-tree -r --name-only` and `git show` on exact commit `d5ee731e790324101f395715d9b68c715ae868cb` (`wc -l`, newline count, and Python `splitlines()` all agree):

| Scope | Expected | Actual |
|---|---:|---:|
| `src/graph/*.ts` file count | 79 | **79** |
| `src/graph/*.ts` physical lines | 27,953 | **27,953** |
| `src/graph/uid.ts` | 39 | **39** |
| `src/graph/assertion-selection.ts` | 139 | **139** |
| `src/graph/assertion-read.ts` | 705 | **705** |
| `src/graph/write.ts` | 1,669 | **1,669** |
| **Control bucket sum** | **2,552** | **2,552** |

## 7. Artifacts & Reproducibility Commands

- Portable modules (reusable verbatim in `kernel-v2` A13): `benchmarks/s5/config.ts`, `benchmarks/s5/isolation.ts`, `benchmarks/s5/isolation.test.ts`, `benchmarks/s5/generator.ts`, `benchmarks/s5/generator.test.ts`, `benchmarks/s5/stats.ts`
- `main`-specific harness & loader: `benchmarks/s5/contract.ts`, `benchmarks/s5/fast-copy-load.ts`, `benchmarks/s5/main-baseline.ts`
- Raw artifacts (no personal data, no dumps, <800 KiB total):
  - `benchmarks/s5/artifacts/A13-baseline-load-manifest.json` (`283 KiB`)
  - `benchmarks/s5/artifacts/A13-baseline-raw.json` (`344 KiB`)
  - `benchmarks/s5/artifacts/A13-baseline-summary.json` (`164 KiB`)
  - `benchmarks/s5/artifacts/A13-baseline-summary.csv` (`3.2 KiB`)

```bash
# 1. Portable unit tests (isolation refusals + generator invariants)
bun test --config=/dev/null benchmarks/s5/isolation.test.ts benchmarks/s5/generator.test.ts

# 2. Determinism check at full scale
bun benchmarks/s5/main-baseline.ts verify-determinism --seed 4672 --vertices 960000 --edges 1920000

# 3. Load baseline (disposable PG 18.6.1 unix-socket cluster, listen_addresses='')
export MADARCH_S5_TEST_CLUSTER=disposable-local-s5-v1
bun benchmarks/s5/fast-copy-load.ts \
  --socket /work/s5-pg/sock --port 55472 --database baseline --user s5_bench \
  --psql /home/madarch/madarch/tools/postgresql/18.6.1/bin/psql \
  --seed 4672 --vertices 960000 --edges 1920000 \
  --out /work/reports/A13-baseline-load-manifest.json

# 4. Measure all 30 interleaved slots (20 warmups + 200 measured each)
bun benchmarks/s5/main-baseline.ts measure \
  --socket /work/s5-pg/sock --port 55472 --database baseline --user s5_bench \
  --manifest /work/reports/A13-baseline-load-manifest.json \
  --warmup 20 --measure 200 \
  --out-raw /work/reports/A13-baseline-raw.json \
  --out-summary /work/reports/A13-baseline-summary.json \
  --out-csv /work/reports/A13-baseline-summary.csv
```

READY 23d676cf9f47f76f2c55930f74be2a9476043291
