import { withSpan } from '../obs/trace.js';
/** The store owner is the only schema writer. Clients import store-readiness instead. */
import type { DatabaseOwner } from './database-owner.js';
import type { GraphContract } from '../graph/contract.js';
import { EMPTY_CONTRACT } from '../graph/contract.js';
import { withAssertionContract } from '../graph/system-contract.js';
import { validateValueContracts } from '../graph/value-validation.js';
import { prepareGraphSchema } from './schemas/graph.js';
import { historySchema } from './schemas/history.js';
import { pinnedTextIndexSchema } from './schemas/pinned-text-index.js';
import { pinnedTextIndex } from './pinned-text-index.js';
import { prepareQueueSchema } from './schemas/queue.js';
import { withManifestContract } from '../graph/manifest-contract.js';
import { readPublishedManifest } from '../graph/manifest-publication.js';
import { publicationContractOf } from '../graph/publication-contract.js';
import { readKindAssertions } from '../graph/records.js';
import { acquireGraphWriteLock } from '../graph/write.js';
import { authoredHistoryIn } from './authored-import.js';
import { SCHEMA_LOCK_SQL, storeSchemaLockKey } from './schema-lock.js';

/** Add module-owned schemas here, never in a reader or fill constructor. */
export interface StoreSchema {
  readonly name: string;
  prepare(owner: DatabaseOwner): Promise<void>;
}
export interface PrepareStoreOptions {
  readonly contract?: GraphContract;
  readonly reset?: boolean;
  readonly preserveExisting?: true;
  readonly historyOnly?: boolean;
  readonly modules?: readonly StoreSchema[];
  readonly queue?: Parameters<typeof prepareQueueSchema>[1];
}
/** Called before publishing a store or changed contract to any client. */
export async function prepareStore(owner: DatabaseOwner, options: PrepareStoreOptions = {}): Promise<{ reset: boolean }> {
  if (options.contract !== undefined) validateValueContracts(withAssertionContract(options.contract));
  await owner.ready;
  if (options.reset === true) {
    await owner.transaction('write', async (tx) => {
      await acquireGraphWriteLock(tx);
      await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query(SCHEMA_LOCK_SQL, [storeSchemaLockKey()]));
      // Writers that already started finish before these preservation checks; later writers cannot race the drop.
      const graphInstalled = (await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query<{ installed: boolean }>("SELECT to_regclass('public.assertion') IS NOT NULL AS installed"))).rows[0]!.installed;
      if (await authoredHistoryIn(tx)) throw new Error(`${owner.location}:1: start over is refused: this store holds person-authored history; nothing was removed`);
      const live = graphInstalled ? await readKindAssertions(tx, 'vertex', 'system.run', ['state']) : [];
      if (live.some(run => !['succeeded', 'failed', 'cancelled'].includes(String(run.values['state'])))) throw new Error(`${owner.location}:1: a fill of this product is running; start over after it ends`);
      await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('DROP SCHEMA public CASCADE'));
      await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('DROP SCHEMA IF EXISTS madarch_meta CASCADE'));
      await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('DROP SCHEMA IF EXISTS pgboss CASCADE'));
      await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('CREATE SCHEMA public'));
    });
  }

  await owner.transaction('write', async (tx) => {
    await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query(SCHEMA_LOCK_SQL, [storeSchemaLockKey()]));
    await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('CREATE EXTENSION IF NOT EXISTS btree_gist'));
    // The pinned-text cache's trigram index reads this extension (ADR 0042, "Store and match").
    await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query('CREATE EXTENSION IF NOT EXISTS pg_trgm'));
  });
  if (options.historyOnly === true) {
    await historySchema.prepare(owner);
    return { reset: false };
  }
  const graphState = await owner.transaction('snapshot', async (tx): Promise<{ installed: boolean; legacy: boolean; contract?: GraphContract }> => {
    const metadata = await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () =>
      await tx.query<{ present: boolean }>("SELECT to_regclass('madarch_meta.schema_stamp') IS NOT NULL AS present"));
    if (!metadata.rows[0]!.present) return { installed: false, legacy: false };
    const { installed, legacy } = (await withSpan('db.prepare-store.prepareStore', { 'db.system': 'postgres' }, async () => await tx.query<{
      installed: boolean; legacy: boolean;
    }>(`SELECT EXISTS(SELECT 1 FROM madarch_meta.schema_stamp WHERE name = 'one-graph') AS installed,
        to_regclass('public.agent_usage') IS NOT NULL
        OR EXISTS(SELECT 1 FROM madarch_meta.schema_stamp WHERE name = 'agent-usage') AS legacy`))).rows[0]!;
    if (options.contract !== undefined || !installed || !legacy) return { installed, legacy };
    const manifest = await readPublishedManifest(tx, { contract: withAssertionContract(withManifestContract(EMPTY_CONTRACT)), currentValues: true });
    return { installed, legacy, ...(manifest === undefined ? {} : { contract: publicationContractOf(manifest) }) };
  });
  const graph = options.contract !== undefined || !graphState.installed || graphState.legacy
    ? await prepareGraphSchema(owner, options.contract ?? graphState.contract ?? EMPTY_CONTRACT,
      options.preserveExisting ? { preserveExisting: true } : undefined)
    : { reset: false };
  for (const schema of options.modules ?? []) await schema.prepare(owner);
  await pinnedTextIndexSchema.prepare(owner);
  // The cache is rebuildable: an abandoned staging build and a superseded publication expire here, before any role
  // serves a page, so a store that stopped mid-build costs nothing until step 2 fills it again (ADR 0042).
  await pinnedTextIndex.sweep(owner);
  await prepareQueueSchema(owner, options.queue);
  return graph;
}
