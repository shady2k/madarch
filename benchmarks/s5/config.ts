/**
 * Portable S5 benchmark configuration (no imports from repository internals).
 * Reused verbatim by kernel-v2 candidate run (A13) so baseline and candidate share identical inputs and budgets.
 */

export const S5_TEST_MARKER_ENV = 'MADARCH_S5_TEST_CLUSTER';
export const S5_TEST_MARKER_VALUE = 'disposable-local-s5-v1';

export const S5_ALLOWED_DATABASES = ['baseline', 'candidate'] as const;
export type S5DatabaseName = (typeof S5_ALLOWED_DATABASES)[number];

export const S5_ALLOWED_SOCKET_ROOTS = ['/work/s5-pg', '/tmp/s5-pg'] as const;
export const S5_FORBIDDEN_PORTS = [5432, 7823] as const;
export const S5_DEFAULT_PORT = 55472;

export const S5_SEED = 4672;
export const S5_VERTEX_COUNT = 960_000;
export const S5_EDGE_COUNT = 1_920_000;
export const S5_SCOPE_COUNT = 2;
export const S5_TWO_AUTHOR_RATIO = 0.1;
export const S5_RETRACT_RATIO_OF_TWO_AUTHOR = 0.5;

export const S5_WARMUP_COUNT = 20;
export const S5_MEASURE_COUNT = 200;
export const S5_SERIES_COUNT = 3;
export const S5_CONCURRENCY_LEVELS = [1, 8] as const;

export const S5_PAGE_SIZE = 50;
export const S5_PAGE_COMPARE_SIZE = 5;
export const S5_BATCH_SIZE = 100;

export const S5_POOL_MAX = 8;
export const S5_PG_BUDGET = {
  max_connections: 32,
  shared_buffers: '512MB',
  work_mem: '16MB',
  maintenance_work_mem: '256MB',
  effective_cache_size: '2GB',
  wal_buffers: '16MB',
  checkpoint_completion_target: '0.9',
  max_wal_size: '1GB',
  fsync: 'on',
  synchronous_commit: 'on',
  full_page_writes: 'on',
  listen_addresses: '',
  port: S5_DEFAULT_PORT,
  default_transaction_isolation: 'read committed',
} as const;

export const S5_TIMESTAMPS = {
  authorAValidFrom: '2026-01-01T00:00:00.000Z',
  authorBValidFrom: '2026-01-02T00:00:00.000Z',
  retractAValidFrom: '2026-01-03T00:00:00.000Z',
  sliceBeforeB: '2026-01-01T12:00:00.000Z',
  sliceAfterB: '2026-01-02T12:00:00.000Z',
  sliceAfterRetract: '2026-01-03T12:00:00.000Z',
  currentValidAt: '2026-01-10T00:00:00.000Z',
  writerBaseValidFrom: '2026-02-01T00:00:00.000Z',
} as const;

export const S5_PROFILES = [
  'uid_read',
  'neighbors_page_50',
  'two_hop_path',
  'historical_slice',
  'batch_100_with_retract',
] as const;
export type S5Profile = (typeof S5_PROFILES)[number];

export interface S5RunSlot {
  readonly order: number;
  readonly series: 1 | 2 | 3;
  readonly concurrency: 1 | 8;
  readonly profile: S5Profile;
}

/**
 * Deterministic interleaved run order (30 slots = 5 profiles × 3 series × 2 concurrency levels).
 * Baseline and candidate execute this exact sequence to cancel cache-warming and drift bias.
 */
export function buildInterleavedRunOrder(): readonly S5RunSlot[] {
  const slots: S5RunSlot[] = [];
  let order = 1;
  for (const series of [1, 2, 3] as const) {
    const shifted = S5_PROFILES.map((_, idx) => S5_PROFILES[(idx + series - 1) % S5_PROFILES.length]!);
    const orderedProfiles = series % 2 === 1 ? shifted : [...shifted].reverse();
    const concurrencies = series % 2 === 1 ? ([1, 8] as const) : ([8, 1] as const);
    for (const profile of orderedProfiles) {
      for (const concurrency of concurrencies) {
        slots.push({ order: order++, series, concurrency, profile });
      }
    }
  }
  return slots;
}
