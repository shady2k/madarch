/**
 * S5 baseline loader & benchmark harness for main (d5ee731e7).
 * Uses ONLY main's real schema (prepareGraphSchema), real triggers, real pg Pool,
 * real read helpers (loadAssertions, activeExistenceSql) and real writer (writeAssertions).
 *
 * Subcommands:
 *   verify-determinism [--vertices N] [--edges M]
 *   load               --socket DIR --port P --database baseline --user ROLE [--vertices N] [--edges M] --out FILE
 *   measure            --socket DIR --port P --database baseline --user ROLE --manifest FILE --out-raw FILE --out-summary FILE --out-csv FILE
 */
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Pool, type PoolClient } from 'pg';
import type { SqlExecutor } from '../../src/sql-driver.js';
import { createPostgresDatabaseOwner } from '../../src/adapters/database-owner.js';
import { prepareGraphSchema } from '../../src/adapters/schemas/graph.js';
import { assertionValueTableName } from '../../src/graph/contract.js';
import { activeExistenceSql, loadAssertions } from '../../src/graph/assertion-read.js';
import {
  bindWriteCapability,
  bootstrapWriteIdentity,
  preparePublicationContract,
  unbindWriteCapability,
  writeAssertions,
  type AssertionInput,
} from '../../src/graph/write.js';
import {
  S5_BATCH_SIZE,
  S5_DEFAULT_PORT,
  S5_EDGE_COUNT,
  S5_MEASURE_COUNT,
  S5_PAGE_COMPARE_SIZE,
  S5_PAGE_SIZE,
  S5_POOL_MAX,
  S5_SEED,
  S5_TIMESTAMPS,
  S5_VERTEX_COUNT,
  S5_WARMUP_COUNT,
  buildInterleavedRunOrder,
  type S5Profile,
} from './config.js';
import { assertS5Isolation, type S5ConnectionTarget } from './isolation.js';
import {
  buildWorkload,
  computeDatasetDigest,
  deterministicUid,
  edgeExistsFactFlags,
  edgeUid,
  expectedDatasetCounts,
  generateEdges,
  scopeOfVertex,
  scopeUid,
  vertexExistsFactFlags,
  vertexName,
  vertexTitleFactFlags,
  vertexTitleForScope,
  vertexUid,
  type S5DatasetCounts,
  type S5GeneratorConfig,
} from './generator.js';
import { buildS5Identities, S5_CONTRACT, S5_EDGE_KIND, S5_NODE_KIND, type S5SystemIdentities } from './contract.js';
import { median, round3, summarizeSeries, type SeriesSummary } from './stats.js';

interface ParsedArgs {
  readonly command: string;
  readonly flags: ReadonlyMap<string, string>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const command = argv[0] ?? '';
  const flags = new Map<string, string>();
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      flags.set(key, 'true');
    } else {
      flags.set(key, val);
      i++;
    }
  }
  return { command, flags };
}

function requireFlag(flags: ReadonlyMap<string, string>, name: string): string {
  const val = flags.get(name);
  if (!val) throw new Error(`missing required flag --${name}`);
  return val;
}

function parseIntFlag(flags: ReadonlyMap<string, string>, name: string, fallback: number): number {
  const raw = flags.get(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid integer for --${name}: ${raw}`);
  return n;
}

function validatedTarget(flags: ReadonlyMap<string, string>): S5ConnectionTarget {
  const host = requireFlag(flags, 'socket');
  const port = parseIntFlag(flags, 'port', S5_DEFAULT_PORT);
  const database = requireFlag(flags, 'database');
  const user = requireFlag(flags, 'user');
  const mode = flags.get('mode') === 'loopback' ? 'loopback' : 'unix';
  return assertS5Isolation({
    env: process.env,
    target: { mode, host, port, database, user },
  });
}

function ensureDirFor(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

interface CountingExecutor {
  readonly executor: SqlExecutor;
  getCount(): number;
}

function wrapCountingClient(client: PoolClient): CountingExecutor {
  let count = 0;
  const executor: SqlExecutor = {
    async query<Row extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      values?: readonly unknown[],
    ): Promise<{ rows: Row[] }> {
      count++;
      const res = await client.query(sql, values ? [...values] : undefined);
      return { rows: res.rows as Row[] };
    },
  };
  return { executor, getCount: () => count };
}

async function withTransaction<T>(
  pool: Pool,
  mode: 'read' | 'write',
  work: (tx: CountingExecutor, client: PoolClient) => Promise<T>,
): Promise<{ result: T; sqlCount: number }> {
  const client = await pool.connect();
  const wrapped = wrapCountingClient(client);
  let committed = false;
  let result: T;
  try {
    await wrapped.executor.query(mode === 'read' ? 'BEGIN READ ONLY' : 'BEGIN');
    result = await work(wrapped, client);
    await wrapped.executor.query('COMMIT');
    committed = true;
    return { result, sqlCount: wrapped.getCount() };
  } catch (err) {
    if (!committed) {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw err;
  } finally {
    unbindWriteCapability(wrapped.executor);
    client.release();
  }
}

interface EntityMap {
  readonly nodeKind: string;
  readonly edgeKind: string;
  readonly assertionKind: string;
  readonly subjectEdgeKind: string;
  readonly sourceEdgeKind: string;
  readonly authorEdgeKind: string;
  readonly operationEdgeKind: string;
  readonly pluginKind: string;
  readonly operationKind: string;
  readonly productKind: string;
}

interface SystemNodeIds {
  readonly productId: string;
  readonly sourceAId: string;
  readonly sourceBId: string;
  readonly authorAId: string;
  readonly authorBId: string;
  readonly writerSourceId: string;
  readonly writerAuthorId: string;
  readonly loadOpId: string;
  readonly writeOpId: string;
}

async function lookupEntities(client: PoolClient): Promise<EntityMap> {
  const res = await client.query<{ id: string; name: string; sort: string }>(
    'SELECT id::text, name, sort FROM entity',
  );
  const byKey = new Map<string, string>(res.rows.map((r) => [`${r.sort}:${r.name}`, r.id]));
  const need = (sort: string, name: string): string => {
    const id = byKey.get(`${sort}:${name}`);
    if (!id) throw new Error(`missing entity ${sort}:${name}`);
    return id;
  };
  return {
    nodeKind: need('node', S5_NODE_KIND),
    edgeKind: need('edge', S5_EDGE_KIND),
    assertionKind: need('node', 'system.assertion'),
    subjectEdgeKind: need('edge', 'system.assertion-subject'),
    sourceEdgeKind: need('edge', 'system.assertion-source'),
    authorEdgeKind: need('edge', 'system.assertion-author'),
    operationEdgeKind: need('edge', 'system.assertion-operation'),
    pluginKind: need('node', 'plugin'),
    operationKind: need('node', 'system.operation'),
    productKind: need('node', 'system.product'),
  };
}

async function ensureBootstrapIdentities(
  pool: Pool,
  ids: S5SystemIdentities,
  entities: EntityMap,
): Promise<SystemNodeIds> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx: SqlExecutor = {
      async query<Row extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) {
        const res = await client.query(sql, values ? [...values] : undefined);
        return { rows: res.rows as Row[] };
      },
    };
    await bootstrapWriteIdentity(tx, 'system.product', ids.productUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.sourceAUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.sourceBUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.authorAUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.authorBUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.writerSourceUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'plugin', ids.writerAuthorUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'system.operation', ids.loadOperationUid, ids.productUid, 1);
    await bootstrapWriteIdentity(tx, 'system.operation', ids.writeOperationUid, ids.productUid, 1);

    const rows = await client.query<{ id: string; uid: string }>(
      'SELECT id::text, uid::text FROM node WHERE uid = ANY($1::uuid[])',
      [[
        ids.productUid, ids.sourceAUid, ids.sourceBUid, ids.authorAUid, ids.authorBUid,
        ids.writerSourceUid, ids.writerAuthorUid, ids.loadOperationUid, ids.writeOperationUid,
      ]],
    );
    const byUid = new Map(rows.rows.map((r) => [r.uid, r.id]));
    const need = (u: string): string => {
      const id = byUid.get(u);
      if (!id) throw new Error(`missing system node ${u}`);
      return id;
    };
    // Mark plugin sources/authors active via $exists so active-endpoint checks always pass.
    const existsTable = assertionValueTableName('plugin', 'vertex', '$exists');
    const sourceNodeIds = [
      { key: 'sourceA', uid: ids.sourceAUid, id: need(ids.sourceAUid) },
      { key: 'sourceB', uid: ids.sourceBUid, id: need(ids.sourceBUid) },
      { key: 'writerSource', uid: ids.writerSourceUid, id: need(ids.writerSourceUid) },
      { key: 'writerAuthor', uid: ids.writerAuthorUid, id: need(ids.writerAuthorUid) },
    ];
    for (const s of sourceNodeIds) {
      const existing = await client.query<{ c: string }>(
        `SELECT count(*)::text AS c FROM assertion_vertex_subject avs JOIN edge se ON se.id = avs.subject_edge_id WHERE se.to_node = $1::bigint`,
        [s.id],
      );
      if (Number(existing.rows[0]!.c) > 0) continue;
      const aUid = deterministicUid('s5.bootstrap.assert', s.key);
      const subjEdgeUid = deterministicUid('s5.bootstrap.subj', s.key);
      const srcEdgeUid = deterministicUid('s5.bootstrap.src', s.key);
      const authEdgeUid = deterministicUid('s5.bootstrap.auth', s.key);
      const opEdgeUid = deterministicUid('s5.bootstrap.op', s.key);
      await client.query(
        `WITH a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           VALUES ($1::bigint, $2::uuid, '{}'::jsonb, $3::uuid, 1) RETURNING id
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation)
           SELECT id, '$exists', NULL, 1, $4::timestamptz, NULL, 'assert' FROM a_node RETURNING assertion_id
         ), subj_e AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT $5::uuid, $6::bigint, id, $7::bigint, '', 1 FROM a_node RETURNING id
         ), avs AS (
           INSERT INTO assertion_vertex_subject(assertion_id, subject_edge_id)
           SELECT a_hdr.assertion_id, subj_e.id FROM a_hdr, subj_e
         ), lin AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT x.u, x.k, a_node.id, x.t, '', 1 FROM a_node, (VALUES
             ($8::uuid, $9::bigint, $10::bigint),
             ($11::uuid, $12::bigint, $13::bigint),
             ($14::uuid, $15::bigint, $16::bigint)
           ) x(u, k, t)
         )
         INSERT INTO "${existsTable}"(assertion_id, value)
         SELECT assertion_id, TRUE FROM a_hdr`,
        [
          entities.assertionKind, aUid, ids.productUid, S5_TIMESTAMPS.authorAValidFrom,
          subjEdgeUid, entities.subjectEdgeKind, s.id,
          srcEdgeUid, entities.sourceEdgeKind, s.id,
          authEdgeUid, entities.authorEdgeKind, s.id,
          opEdgeUid, entities.operationEdgeKind, need(ids.loadOperationUid),
        ],
      );
    }
    await client.query('COMMIT');
    return {
      productId: need(ids.productUid),
      sourceAId: need(ids.sourceAUid),
      sourceBId: need(ids.sourceBUid),
      authorAId: need(ids.authorAUid),
      authorBId: need(ids.authorBUid),
      writerSourceId: need(ids.writerSourceUid),
      writerAuthorId: need(ids.writerAuthorUid),
      loadOpId: need(ids.loadOperationUid),
      writeOpId: need(ids.writeOperationUid),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

interface VertexAssertionBatch {
  readonly aUids: string[];
  readonly subjEdgeUids: string[];
  readonly subjectIds: string[];
  readonly srcEdgeUids: string[];
  readonly authEdgeUids: string[];
  readonly opEdgeUids: string[];
  readonly boolValues?: boolean[];
  readonly textValues?: string[];
}

async function flushVertexAssertions(
  client: PoolClient,
  entities: EntityMap,
  productUid: string,
  sourceId: string,
  authorId: string,
  opId: string,
  property: '$exists' | 'name' | 'title',
  operation: 'assert' | 'retract',
  validFrom: string,
  valueTable: string,
  batch: VertexAssertionBatch,
  inOpenTx = false,
  bulkMode = false,
): Promise<void> {
  if (batch.aUids.length === 0) return;
  if (!inOpenTx) await client.query('BEGIN');
  const seqCols = bulkMode ? ', recorded_at, recorded_sequence' : '';
  const seqVals = bulkMode ? ", clock_timestamp(), nextval('graph_recorded_seq')" : '';
  try {
    if (operation === 'retract') {
      await client.query(
        `WITH inp AS (
           SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::bigint[], $4::uuid[], $5::uuid[], $6::uuid[])
             WITH ORDINALITY AS t(a_uid, se_uid, subj_id, src_uid, auth_uid, op_uid, ord)
         ), a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           SELECT $7::bigint, a_uid, '{}'::jsonb, $8::uuid, 1 FROM inp ORDER BY ord
           RETURNING id, uid
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation${seqCols})
           SELECT n.id, $9::text, NULL, 1, $10::timestamptz, NULL, 'retract'${seqVals}
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING assertion_id
         ), subj_e AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT i.se_uid, $11::bigint, n.id, i.subj_id, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING id, uid
         ), avs AS (
           INSERT INTO assertion_vertex_subject(assertion_id, subject_edge_id)
           SELECT n.id, se.id
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN subj_e se ON se.uid = i.se_uid JOIN a_hdr h ON h.assertion_id = n.id
         )
         INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
         SELECT x.u, x.k, n.id, x.t, '', 1
         FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
         CROSS JOIN LATERAL (VALUES
           (i.src_uid, $12::bigint, $13::bigint),
           (i.auth_uid, $14::bigint, $15::bigint),
           (i.op_uid, $16::bigint, $17::bigint)
         ) AS x(u, k, t)`,
        [
          batch.aUids, batch.subjEdgeUids, batch.subjectIds, batch.srcEdgeUids, batch.authEdgeUids, batch.opEdgeUids,
          entities.assertionKind, productUid, property, validFrom,
          entities.subjectEdgeKind,
          entities.sourceEdgeKind, sourceId,
          entities.authorEdgeKind, authorId,
          entities.operationEdgeKind, opId,
        ],
      );
    } else if (property === '$exists') {
      await client.query(
        `WITH inp AS (
           SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::bigint[], $4::uuid[], $5::uuid[], $6::uuid[], $7::boolean[])
             WITH ORDINALITY AS t(a_uid, se_uid, subj_id, src_uid, auth_uid, op_uid, val, ord)
         ), a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           SELECT $8::bigint, a_uid, '{}'::jsonb, $9::uuid, 1 FROM inp ORDER BY ord
           RETURNING id, uid
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation${seqCols})
           SELECT n.id, '$exists', NULL, 1, $10::timestamptz, NULL, 'assert'${seqVals}
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING assertion_id
         ), subj_e AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT i.se_uid, $11::bigint, n.id, i.subj_id, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING id, uid
         ), avs AS (
           INSERT INTO assertion_vertex_subject(assertion_id, subject_edge_id)
           SELECT n.id, se.id
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN subj_e se ON se.uid = i.se_uid JOIN a_hdr h ON h.assertion_id = n.id
         ), lin AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT x.u, x.k, n.id, x.t, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
           CROSS JOIN LATERAL (VALUES
             (i.src_uid, $12::bigint, $13::bigint),
             (i.auth_uid, $14::bigint, $15::bigint),
             (i.op_uid, $16::bigint, $17::bigint)
           ) AS x(u, k, t)
         )
         INSERT INTO "${valueTable}"(assertion_id, value)
         SELECT n.id, i.val
         FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id`,
        [
          batch.aUids, batch.subjEdgeUids, batch.subjectIds, batch.srcEdgeUids, batch.authEdgeUids, batch.opEdgeUids, batch.boolValues,
          entities.assertionKind, productUid, validFrom,
          entities.subjectEdgeKind,
          entities.sourceEdgeKind, sourceId,
          entities.authorEdgeKind, authorId,
          entities.operationEdgeKind, opId,
        ],
      );
    } else {
      await client.query(
        `WITH inp AS (
           SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::bigint[], $4::uuid[], $5::uuid[], $6::uuid[], $7::text[])
             WITH ORDINALITY AS t(a_uid, se_uid, subj_id, src_uid, auth_uid, op_uid, val, ord)
         ), a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           SELECT $8::bigint, a_uid, '{}'::jsonb, $9::uuid, 1 FROM inp ORDER BY ord
           RETURNING id, uid
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation${seqCols})
           SELECT n.id, $18::text, NULL, 1, $10::timestamptz, NULL, 'assert'${seqVals}
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING assertion_id
         ), subj_e AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT i.se_uid, $11::bigint, n.id, i.subj_id, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING id, uid
         ), avs AS (
           INSERT INTO assertion_vertex_subject(assertion_id, subject_edge_id)
           SELECT n.id, se.id
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN subj_e se ON se.uid = i.se_uid JOIN a_hdr h ON h.assertion_id = n.id
         ), lin AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT x.u, x.k, n.id, x.t, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
           CROSS JOIN LATERAL (VALUES
             (i.src_uid, $12::bigint, $13::bigint),
             (i.auth_uid, $14::bigint, $15::bigint),
             (i.op_uid, $16::bigint, $17::bigint)
           ) AS x(u, k, t)
         )
         INSERT INTO "${valueTable}"(assertion_id, value)
         SELECT n.id, i.val
         FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id`,
        [
          batch.aUids, batch.subjEdgeUids, batch.subjectIds, batch.srcEdgeUids, batch.authEdgeUids, batch.opEdgeUids, batch.textValues,
          entities.assertionKind, productUid, validFrom,
          entities.subjectEdgeKind,
          entities.sourceEdgeKind, sourceId,
          entities.authorEdgeKind, authorId,
          entities.operationEdgeKind, opId,
          property,
        ],
      );
    }
    if (!inOpenTx) await client.query('COMMIT');
  } catch (err) {
    if (!inOpenTx) await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

interface EdgeAssertionBatch {
  readonly aUids: string[];
  readonly edgeIds: string[];
  readonly srcEdgeUids: string[];
  readonly authEdgeUids: string[];
  readonly opEdgeUids: string[];
}

async function flushEdgeAssertions(
  client: PoolClient,
  entities: EntityMap,
  productUid: string,
  sourceId: string,
  authorId: string,
  opId: string,
  operation: 'assert' | 'retract',
  validFrom: string,
  valueTable: string,
  batch: EdgeAssertionBatch,
  bulkMode = false,
): Promise<void> {
  if (batch.aUids.length === 0) return;
  const seqCols = bulkMode ? ', recorded_at, recorded_sequence' : '';
  const seqVals = bulkMode ? ", clock_timestamp(), nextval('graph_recorded_seq')" : '';
  await client.query('BEGIN');
  try {
    if (operation === 'retract') {
      await client.query(
        `WITH inp AS (
           SELECT * FROM unnest($1::uuid[], $2::bigint[], $3::uuid[], $4::uuid[], $5::uuid[])
             WITH ORDINALITY AS t(a_uid, edge_id, src_uid, auth_uid, op_uid, ord)
         ), a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           SELECT $6::bigint, a_uid, '{}'::jsonb, $7::uuid, 1 FROM inp ORDER BY ord
           RETURNING id, uid
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation${seqCols})
           SELECT n.id, '$exists', NULL, 1, $8::timestamptz, NULL, 'retract'${seqVals}
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING assertion_id
         ), aes AS (
           INSERT INTO assertion_edge_subject(assertion_id, edge_id)
           SELECT n.id, i.edge_id
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
         )
         INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
         SELECT x.u, x.k, n.id, x.t, '', 1
         FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
         CROSS JOIN LATERAL (VALUES
           (i.src_uid, $9::bigint, $10::bigint),
           (i.auth_uid, $11::bigint, $12::bigint),
           (i.op_uid, $13::bigint, $14::bigint)
         ) AS x(u, k, t)`,
        [
          batch.aUids, batch.edgeIds, batch.srcEdgeUids, batch.authEdgeUids, batch.opEdgeUids,
          entities.assertionKind, productUid, validFrom,
          entities.sourceEdgeKind, sourceId,
          entities.authorEdgeKind, authorId,
          entities.operationEdgeKind, opId,
        ],
      );
    } else {
      await client.query(
        `WITH inp AS (
           SELECT * FROM unnest($1::uuid[], $2::bigint[], $3::uuid[], $4::uuid[], $5::uuid[])
             WITH ORDINALITY AS t(a_uid, edge_id, src_uid, auth_uid, op_uid, ord)
         ), a_node AS (
           INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
           SELECT $6::bigint, a_uid, '{}'::jsonb, $7::uuid, 1 FROM inp ORDER BY ord
           RETURNING id, uid
         ), a_hdr AS (
           INSERT INTO assertion(assertion_id, property, language, context_id, valid_from, valid_to, operation${seqCols})
           SELECT n.id, '$exists', NULL, 1, $8::timestamptz, NULL, 'assert'${seqVals}
           FROM inp i JOIN a_node n ON n.uid = i.a_uid ORDER BY i.ord
           RETURNING assertion_id
         ), aes AS (
           INSERT INTO assertion_edge_subject(assertion_id, edge_id)
           SELECT n.id, i.edge_id
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
         ), lin AS (
           INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
           SELECT x.u, x.k, n.id, x.t, '', 1
           FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id
           CROSS JOIN LATERAL (VALUES
             (i.src_uid, $9::bigint, $10::bigint),
             (i.auth_uid, $11::bigint, $12::bigint),
             (i.op_uid, $13::bigint, $14::bigint)
           ) AS x(u, k, t)
         )
         INSERT INTO "${valueTable}"(assertion_id, value)
         SELECT n.id, TRUE
         FROM inp i JOIN a_node n ON n.uid = i.a_uid JOIN a_hdr h ON h.assertion_id = n.id`,
        [
          batch.aUids, batch.edgeIds, batch.srcEdgeUids, batch.authEdgeUids, batch.opEdgeUids,
          entities.assertionKind, productUid, validFrom,
          entities.sourceEdgeKind, sourceId,
          entities.authorEdgeKind, authorId,
          entities.operationEdgeKind, opId,
        ],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

interface RecordedCutoff {
  readonly maxRecordedSequence: string;
  readonly maxRecordedAt: string;
}

async function readRecordedCutoff(client: PoolClient): Promise<RecordedCutoff> {
  const res = await client.query<{ seq: string; at: string }>(
    "SELECT coalesce(max(recorded_sequence), 0)::text AS seq, coalesce(max(recorded_at), now())::text AS at FROM assertion",
  );
  return { maxRecordedSequence: res.rows[0]!.seq, maxRecordedAt: res.rows[0]!.at };
}

export interface LoadManifest {
  readonly generatedAt: string;
  readonly seed: number;
  readonly config: S5GeneratorConfig;
  readonly expectedCounts: S5DatasetCounts;
  readonly verifiedCounts: Record<string, string | number>;
  readonly datasetDigestSha256: string;
  readonly pgVersion: string;
  readonly pgSettings: Record<string, string>;
  readonly tableSizes: readonly { table: string; totalBytes: string; tableBytes: string; indexBytes: string; estRows: string }[];
  readonly indexes: readonly { table: string; indexName: string; indexDef: string }[];
  readonly triggers: readonly { table: string; triggerName: string }[];
  readonly databaseSizeBytes: string;
  readonly loadElapsedMs: number;
  readonly loadPhaseMs: Record<string, number>;
  readonly loadPeakRssBytes: number;
  readonly cutoffs: {
    readonly afterAuthorA: RecordedCutoff;
    readonly afterAuthorB: RecordedCutoff;
    readonly afterRetractA: RecordedCutoff;
  };
  readonly target: {
    readonly mode: string;
    readonly database: string;
    readonly port: number;
    readonly user: string;
  };
}

function emptyVertexBatch(): VertexAssertionBatch {
  return { aUids: [], subjEdgeUids: [], subjectIds: [], srcEdgeUids: [], authEdgeUids: [], opEdgeUids: [], boolValues: [], textValues: [] };
}

function emptyEdgeBatch(): EdgeAssertionBatch {
  return { aUids: [], edgeIds: [], srcEdgeUids: [], authEdgeUids: [], opEdgeUids: [] };
}

async function commandLoad(flags: ReadonlyMap<string, string>): Promise<void> {
  const target = validatedTarget(flags);
  const seed = parseIntFlag(flags, 'seed', S5_SEED);
  const vertexCount = parseIntFlag(flags, 'vertices', S5_VERTEX_COUNT);
  const edgeCount = parseIntFlag(flags, 'edges', S5_EDGE_COUNT);
  const batchSize = parseIntFlag(flags, 'batch', 5_000);
  const bulkMode = flags.get('bulk') === 'true';
  const outPath = requireFlag(flags, 'out');
  const config: S5GeneratorConfig = { seed, vertexCount, edgeCount };
  const expected = expectedDatasetCounts(config);
  const ids = buildS5Identities(seed);
  const scope0 = scopeUid(seed, 0);
  const scope1 = scopeUid(seed, 1);

  const loadStart = performance.now();
  const phaseMs: Record<string, number> = {};
  const trackPhase = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    const res = await fn();
    phaseMs[name] = round3(performance.now() - t0);
    console.log(`[load] phase ${name} completed in ${phaseMs[name]} ms (rss=${Math.round(process.memoryUsage().rss / 1048576)} MiB)`);
    return res;
  };

  const owner = await createPostgresDatabaseOwner({
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.user,
    max: 2,
  });
  await trackPhase('prepareSchema', async () => {
    await prepareGraphSchema(owner, S5_CONTRACT);
  });
  await owner.close();

  const pool = new Pool({
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.user,
    max: 2,
  });
  try {
    const client = await pool.connect();
    let entities: EntityMap;
    let sysIds: SystemNodeIds;
    try {
      entities = await lookupEntities(client);
      sysIds = await ensureBootstrapIdentities(pool, ids, entities);
    } finally {
      client.release();
    }

    const vExistsTable = assertionValueTableName(S5_NODE_KIND, 'vertex', '$exists');
    const vNameTable = assertionValueTableName(S5_NODE_KIND, 'vertex', 'name');
    const vTitleTable = assertionValueTableName(S5_NODE_KIND, 'vertex', 'title');
    const eExistsTable = assertionValueTableName(S5_EDGE_KIND, 'edge', '$exists');

    // Keep compact nodeId array (Float64 exact up to 2^53) indexed by logical vertex index.
    const vertexNodeIds = new Array<string>(vertexCount);
    const loadClient = await pool.connect();
    const bulkTables = ['node', 'edge', 'assertion', 'assertion_vertex_subject', 'assertion_edge_subject', vExistsTable, vNameTable, vTitleTable, eExistsTable];
    try {
      let enabledTriggersBefore = 0;
      if (bulkMode) {
        const before = await loadClient.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`,
        );
        enabledTriggersBefore = Number(before.rows[0]!.c);
        for (const tbl of bulkTables) {
          await loadClient.query(`ALTER TABLE "${tbl}" DISABLE TRIGGER USER`);
        }
        console.log(`[load] bulkMode: disabled USER triggers on ${bulkTables.length} tables (PK/UNIQUE/CHECK/FK remain enforced; ${enabledTriggersBefore} user triggers saved)`);
      }

      // Phase 1+2: Insert logical vertices WITH immutable key 'name', '$exists', and 'title' assertions by Author A
      // in the same transaction so main's deferred IMMUTABLE_KEY trigger validates authentically.
      await trackPhase('vertices_and_assert_a', async () => {
        for (let start = 0; start < vertexCount; start += batchSize) {
          const end = Math.min(vertexCount, start + batchSize);
          const uids: string[] = [];
          const keys: string[] = [];
          const scopes: string[] = [];
          for (let i = start; i < end; i++) {
            uids.push(vertexUid(seed, i, vertexCount));
            keys.push(JSON.stringify({ name: vertexName(i) }));
            scopes.push(scopeOfVertex(i, vertexCount) === 0 ? scope0 : scope1);
          }
          await loadClient.query('BEGIN');
          try {
            const res = await loadClient.query<{ id: string }>(
              `INSERT INTO node(entity_id, uid, key, identity_scope, context_id)
               SELECT $1::bigint, t.u, t.k::jsonb, t.s, 1
               FROM unnest($2::uuid[], $3::text[], $4::uuid[]) WITH ORDINALITY AS t(u, k, s, ord)
               ORDER BY t.ord
               RETURNING id::text`,
              [entities.nodeKind, uids, keys, scopes],
            );
            const existsBatch = emptyVertexBatch();
            const nameBatch = emptyVertexBatch();
            const titleBatch = emptyVertexBatch();
            for (let offset = 0; offset < res.rows.length; offset++) {
              const i = start + offset;
              const nid = res.rows[offset]!.id;
              vertexNodeIds[i] = nid;

              const tagE = `va-e-a-${i}`;
              existsBatch.aUids.push(deterministicUid('s5.a', String(seed), tagE));
              existsBatch.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tagE));
              existsBatch.subjectIds.push(nid);
              existsBatch.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tagE));
              existsBatch.authEdgeUids.push(deterministicUid('s5.au', String(seed), tagE));
              existsBatch.opEdgeUids.push(deterministicUid('s5.op', String(seed), tagE));
              existsBatch.boolValues!.push(true);

              const tagN = `va-n-a-${i}`;
              nameBatch.aUids.push(deterministicUid('s5.a', String(seed), tagN));
              nameBatch.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tagN));
              nameBatch.subjectIds.push(nid);
              nameBatch.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tagN));
              nameBatch.authEdgeUids.push(deterministicUid('s5.au', String(seed), tagN));
              nameBatch.opEdgeUids.push(deterministicUid('s5.op', String(seed), tagN));
              nameBatch.textValues!.push(vertexName(i));

              const tagT = `va-t-a-${i}`;
              titleBatch.aUids.push(deterministicUid('s5.a', String(seed), tagT));
              titleBatch.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tagT));
              titleBatch.subjectIds.push(nid);
              titleBatch.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tagT));
              titleBatch.authEdgeUids.push(deterministicUid('s5.au', String(seed), tagT));
              titleBatch.opEdgeUids.push(deterministicUid('s5.op', String(seed), tagT));
              titleBatch.textValues!.push(vertexTitleForScope(i, vertexCount));
            }
            await flushVertexAssertions(
              loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
              '$exists', 'assert', S5_TIMESTAMPS.authorAValidFrom, vExistsTable, existsBatch, true, bulkMode,
            );
            await flushVertexAssertions(
              loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
              'name', 'assert', S5_TIMESTAMPS.authorAValidFrom, vNameTable, nameBatch, true, bulkMode,
            );
            await flushVertexAssertions(
              loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
              'title', 'assert', S5_TIMESTAMPS.authorAValidFrom, vTitleTable, titleBatch, true, bulkMode,
            );
            await loadClient.query('COMMIT');
          } catch (err) {
            await loadClient.query('ROLLBACK').catch(() => undefined);
            throw err;
          }
          if ((end % 100_000) === 0 || end === vertexCount) {
            console.log(`[load] vertices + A asserts ${end}/${vertexCount}`);
          }
        }
      });

      // Phase 3: Insert all logical edges + Author A asserts edge $exists.
      const dualEdgeIds: string[] = [];
      const retractEdgeIds: string[] = [];
      await trackPhase('edges_and_assert_a', async () => {
        let eUids: string[] = [];
        let fromIds: string[] = [];
        let toIds: string[] = [];
        let eScopes: string[] = [];
        let eIndices: number[] = [];

        const flushEdgesChunk = async (): Promise<void> => {
          if (eUids.length === 0) return;
          await loadClient.query('BEGIN');
          const res = await loadClient.query<{ id: string }>(
            `INSERT INTO edge(uid, entity_id, from_node, to_node, discriminator, context_id)
             SELECT t.u, $1::bigint, t.f, t.to_n, '', 1
             FROM unnest($2::uuid[], $3::bigint[], $4::bigint[]) WITH ORDINALITY AS t(u, f, to_n, ord)
             ORDER BY t.ord
             RETURNING id::text`,
            [entities.edgeKind, eUids, fromIds, toIds],
          );
          await loadClient.query('COMMIT');
          const ea = emptyEdgeBatch();
          for (let j = 0; j < res.rows.length; j++) {
            const eid = res.rows[j]!.id;
            const eIdx = eIndices[j]!;
            const tag = `ea-a-${eIdx}`;
            ea.aUids.push(deterministicUid('s5.a', String(seed), tag));
            ea.edgeIds.push(eid);
            ea.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
            ea.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
            ea.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
            const flags = edgeExistsFactFlags(eIdx, vertexCount);
            if (flags.dualAuthor) dualEdgeIds.push(`${eIdx}:${eid}`);
            if (flags.retractA) retractEdgeIds.push(`${eIdx}:${eid}`);
          }
          await flushEdgeAssertions(
            loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
            'assert', S5_TIMESTAMPS.authorAValidFrom, eExistsTable, ea, bulkMode,
          );
          eUids = [];
          fromIds = [];
          toIds = [];
          eScopes = [];
          eIndices = [];
          void eScopes;
        };

        let processed = 0;
        for (const e of generateEdges(config)) {
          eUids.push(edgeUid(seed, e.from, e.to));
          fromIds.push(vertexNodeIds[e.from]!);
          toIds.push(vertexNodeIds[e.to]!);
          eScopes.push(scopeOfVertex(e.from, vertexCount) === 0 ? scope0 : scope1);
          eIndices.push(e.edgeIndex);
          processed++;
          if (eUids.length >= batchSize) {
            await flushEdgesChunk();
            if ((processed % 200_000) === 0 || processed === edgeCount) {
              console.log(`[load] edges + A asserts ${processed}/${edgeCount}`);
            }
          }
        }
        await flushEdgesChunk();
      });

      const afterAuthorA = await readRecordedCutoff(loadClient);
      await Bun.sleep(25);

      // Phase 4: Author B asserts 10% dual-author facts (vertices + edges).
      await trackPhase('dual_author_assert_b', async () => {
        let veB = emptyVertexBatch();
        let vtB = emptyVertexBatch();
        for (let i = 0; i < vertexCount; i++) {
          const nid = vertexNodeIds[i]!;
          if (vertexExistsFactFlags(i).dualAuthor) {
            const tag = `va-e-b-${i}`;
            veB.aUids.push(deterministicUid('s5.a', String(seed), tag));
            veB.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tag));
            veB.subjectIds.push(nid);
            veB.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
            veB.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
            veB.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
            veB.boolValues!.push(true);
            if (veB.aUids.length >= batchSize) {
              await flushVertexAssertions(
                loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
                '$exists', 'assert', S5_TIMESTAMPS.authorBValidFrom, vExistsTable, veB, false, bulkMode,
              );
              veB = emptyVertexBatch();
            }
          }
          if (vertexTitleFactFlags(i, vertexCount).dualAuthor) {
            const tag = `va-t-b-${i}`;
            vtB.aUids.push(deterministicUid('s5.a', String(seed), tag));
            vtB.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tag));
            vtB.subjectIds.push(nid);
            vtB.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
            vtB.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
            vtB.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
            vtB.textValues!.push(vertexTitleForScope(i, vertexCount));
            if (vtB.aUids.length >= batchSize) {
              await flushVertexAssertions(
                loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
                'title', 'assert', S5_TIMESTAMPS.authorBValidFrom, vTitleTable, vtB, false, bulkMode,
              );
              vtB = emptyVertexBatch();
            }
          }
        }
        await flushVertexAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
          '$exists', 'assert', S5_TIMESTAMPS.authorBValidFrom, vExistsTable, veB, false, bulkMode,
        );
        await flushVertexAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
          'title', 'assert', S5_TIMESTAMPS.authorBValidFrom, vTitleTable, vtB, false, bulkMode,
        );

        let eeB = emptyEdgeBatch();
        for (const item of dualEdgeIds) {
          const sep = item.indexOf(':');
          const eIdx = item.slice(0, sep);
          const eid = item.slice(sep + 1);
          const tag = `ea-b-${eIdx}`;
          eeB.aUids.push(deterministicUid('s5.a', String(seed), tag));
          eeB.edgeIds.push(eid);
          eeB.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
          eeB.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
          eeB.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
          if (eeB.aUids.length >= batchSize) {
            await flushEdgeAssertions(
              loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
              'assert', S5_TIMESTAMPS.authorBValidFrom, eExistsTable, eeB, bulkMode,
            );
            eeB = emptyEdgeBatch();
          }
        }
        await flushEdgeAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceBId, sysIds.authorBId, sysIds.loadOpId,
          'assert', S5_TIMESTAMPS.authorBValidFrom, eExistsTable, eeB, bulkMode,
        );
      });

      const afterAuthorB = await readRecordedCutoff(loadClient);
      await Bun.sleep(25);

      // Phase 5: Author A retracts half of the dual-author facts (5% of all facts). Author B keeps them alive.
      await trackPhase('retract_author_a', async () => {
        let veR = emptyVertexBatch();
        let vtR = emptyVertexBatch();
        for (let i = 0; i < vertexCount; i++) {
          const nid = vertexNodeIds[i]!;
          if (vertexExistsFactFlags(i).retractA) {
            const tag = `va-e-r-${i}`;
            veR.aUids.push(deterministicUid('s5.a', String(seed), tag));
            veR.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tag));
            veR.subjectIds.push(nid);
            veR.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
            veR.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
            veR.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
            if (veR.aUids.length >= batchSize) {
              await flushVertexAssertions(
                loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
                '$exists', 'retract', S5_TIMESTAMPS.retractAValidFrom, vExistsTable, veR, false, bulkMode,
              );
              veR = emptyVertexBatch();
            }
          }
          if (vertexTitleFactFlags(i, vertexCount).retractA) {
            const tag = `va-t-r-${i}`;
            vtR.aUids.push(deterministicUid('s5.a', String(seed), tag));
            vtR.subjEdgeUids.push(deterministicUid('s5.se', String(seed), tag));
            vtR.subjectIds.push(nid);
            vtR.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
            vtR.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
            vtR.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
            if (vtR.aUids.length >= batchSize) {
              await flushVertexAssertions(
                loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
                'title', 'retract', S5_TIMESTAMPS.retractAValidFrom, vTitleTable, vtR, false, bulkMode,
              );
              vtR = emptyVertexBatch();
            }
          }
        }
        await flushVertexAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
          '$exists', 'retract', S5_TIMESTAMPS.retractAValidFrom, vExistsTable, veR, false, bulkMode,
        );
        await flushVertexAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
          'title', 'retract', S5_TIMESTAMPS.retractAValidFrom, vTitleTable, vtR, false, bulkMode,
        );

        let eeR = emptyEdgeBatch();
        for (const item of retractEdgeIds) {
          const sep = item.indexOf(':');
          const eIdx = item.slice(0, sep);
          const eid = item.slice(sep + 1);
          const tag = `ea-r-${eIdx}`;
          eeR.aUids.push(deterministicUid('s5.a', String(seed), tag));
          eeR.edgeIds.push(eid);
          eeR.srcEdgeUids.push(deterministicUid('s5.sr', String(seed), tag));
          eeR.authEdgeUids.push(deterministicUid('s5.au', String(seed), tag));
          eeR.opEdgeUids.push(deterministicUid('s5.op', String(seed), tag));
          if (eeR.aUids.length >= batchSize) {
            await flushEdgeAssertions(
              loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
              'retract', S5_TIMESTAMPS.retractAValidFrom, eExistsTable, eeR, bulkMode,
            );
            eeR = emptyEdgeBatch();
          }
        }
        await flushEdgeAssertions(
          loadClient, entities, ids.productUid, sysIds.sourceAId, sysIds.authorAId, sysIds.loadOpId,
          'retract', S5_TIMESTAMPS.retractAValidFrom, eExistsTable, eeR, bulkMode,
        );
      });

      const afterRetractA = await readRecordedCutoff(loadClient);

      if (bulkMode) {
        await trackPhase('reenable_triggers_and_checkpoint', async () => {
          for (const tbl of bulkTables) {
            await loadClient.query(`ALTER TABLE "${tbl}" ENABLE TRIGGER USER`);
          }
          const after = await loadClient.query<{ c: string }>(
            `SELECT count(*)::text AS c FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`,
          );
          if (Number(after.rows[0]!.c) !== enabledTriggersBefore) {
            throw new Error(`trigger re-enable mismatch: before=${enabledTriggersBefore} after=${after.rows[0]!.c}`);
          }
          await loadClient.query('CHECKPOINT');
        });
      }

      // Phase 6: ANALYZE to refresh planner statistics before measurements.
      await trackPhase('analyze', async () => {
        await loadClient.query('ANALYZE');
      });

      // Phase 7: Verify exact logical counts and sample semantics using main's real reader.
      const verifiedCounts = await trackPhase('verify_counts_and_semantics', async () => {
        const countsRes = await loadClient.query<{ metric: string; val: string }>(`
          SELECT 'logical_vertices' AS metric, count(*)::text AS val FROM node WHERE entity_id = $1::bigint
          UNION ALL SELECT 'scope0_vertices', count(*)::text FROM node WHERE entity_id = $1::bigint AND identity_scope = $3::uuid
          UNION ALL SELECT 'scope1_vertices', count(*)::text FROM node WHERE entity_id = $1::bigint AND identity_scope = $4::uuid
          UNION ALL SELECT 'logical_edges', count(*)::text FROM edge WHERE entity_id = $2::bigint
          UNION ALL SELECT 'total_assertions', count(*)::text FROM assertion
          UNION ALL SELECT 'bootstrap_plugin_assertions', count(*)::text FROM assertion a JOIN assertion_vertex_subject avs ON avs.assertion_id = a.assertion_id JOIN edge se ON se.id = avs.subject_edge_id JOIN node n ON n.id = se.to_node WHERE n.entity_id = $5::bigint
          UNION ALL SELECT 's5_retract_assertions', count(*)::text FROM assertion WHERE operation = 'retract'
          UNION ALL SELECT 's5_assert_a_source', count(*)::text FROM assertion a JOIN edge se ON se.from_node = a.assertion_id AND se.entity_id = $6::bigint WHERE a.operation = 'assert' AND se.to_node = $7::bigint AND NOT EXISTS (SELECT 1 FROM assertion_vertex_subject avs JOIN edge subje ON subje.id = avs.subject_edge_id JOIN node sn ON sn.id = subje.to_node WHERE avs.assertion_id = a.assertion_id AND sn.entity_id = $5::bigint)
          UNION ALL SELECT 's5_assert_b_source', count(*)::text FROM assertion a JOIN edge se ON se.from_node = a.assertion_id AND se.entity_id = $6::bigint WHERE a.operation = 'assert' AND se.to_node = $8::bigint AND NOT EXISTS (SELECT 1 FROM assertion_vertex_subject avs JOIN edge subje ON subje.id = avs.subject_edge_id JOIN node sn ON sn.id = subje.to_node WHERE avs.assertion_id = a.assertion_id AND sn.entity_id = $5::bigint)
          UNION ALL SELECT 's5_retract_a_source', count(*)::text FROM assertion a JOIN edge se ON se.from_node = a.assertion_id AND se.entity_id = $6::bigint WHERE a.operation = 'retract' AND se.to_node = $7::bigint
        `, [entities.nodeKind, entities.edgeKind, scope0, scope1, entities.pluginKind, entities.sourceEdgeKind, sysIds.sourceAId, sysIds.sourceBId]);
        const countsMap: Record<string, string | number> = {};
        for (const r of countsRes.rows) countsMap[r.metric] = r.val;

        if (Number(countsMap['logical_vertices']) !== expected.vertices) {
          throw new Error(`logical_vertices mismatch: got ${countsMap['logical_vertices']}, expected ${expected.vertices}`);
        }
        if (Number(countsMap['scope0_vertices']) !== expected.scope0Vertices) {
          throw new Error(`scope0_vertices mismatch: got ${countsMap['scope0_vertices']}, expected ${expected.scope0Vertices}`);
        }
        if (Number(countsMap['scope1_vertices']) !== expected.scope1Vertices) {
          throw new Error(`scope1_vertices mismatch: got ${countsMap['scope1_vertices']}, expected ${expected.scope1Vertices}`);
        }
        if (Number(countsMap['logical_edges']) !== expected.edges) {
          throw new Error(`logical_edges mismatch: got ${countsMap['logical_edges']}, expected ${expected.edges}`);
        }
        if (Number(countsMap['s5_assert_a_source']) !== expected.baseFacts + expected.vertices) {
          throw new Error(`s5_assert_a_source mismatch: got ${countsMap['s5_assert_a_source']}, expected ${expected.baseFacts + expected.vertices} (baseFacts ${expected.baseFacts} + immutable key 'name' ${expected.vertices})`);
        }
        if (Number(countsMap['s5_assert_b_source']) !== expected.totalDualAuthorFacts) {
          throw new Error(`s5_assert_b_source mismatch: got ${countsMap['s5_assert_b_source']}, expected ${expected.totalDualAuthorFacts}`);
        }
        if (Number(countsMap['s5_retract_a_source']) !== expected.totalRetractAFacts) {
          throw new Error(`s5_retract_a_source mismatch: got ${countsMap['s5_retract_a_source']}, expected ${expected.totalRetractAFacts}`);
        }

        // Semantic check on vertex 0 (dual-author + retracted by A) through main's loadAssertions.
        const tx: SqlExecutor = {
          async query<Row extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) {
            const res = await loadClient.query(sql, values ? [...values] : undefined);
            return { rows: res.rows as Row[] };
          },
        };
        const nid0 = Number(vertexNodeIds[0]!);
        const beforeRetract = await loadAssertions(tx, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [nid0], {
          validAt: S5_TIMESTAMPS.sliceAfterB,
          recordedAt: afterAuthorB.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const afterRetract = await loadAssertions(tx, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [nid0], {
          validAt: S5_TIMESTAMPS.currentValidAt,
          recordedAt: afterRetractA.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const selectedBefore = beforeRetract.filter((r) => r.selected && r.property === 'title');
        const selectedAfter = afterRetract.filter((r) => r.selected && r.property === 'title');
        const retractedRows = afterRetract.filter((r) => r.operation === 'retract');
        if (selectedBefore.length === 0 || selectedAfter.length === 0) {
          throw new Error(`semantic check failed for vertex 0: selectedBefore=${selectedBefore.length} selectedAfter=${selectedAfter.length}`);
        }
        if (selectedAfter[0]!.source !== ids.sourceBUid || retractedRows.length < 2) {
          throw new Error(`semantic check failed: expected sourceB surviving retraction (got ${selectedAfter[0]!.source}, retracted=${retractedRows.length})`);
        }
        return countsMap;
      });

      const pgVersionRes = await loadClient.query<{ version: string }>('SELECT version()');
      const pgSettingsRes = await loadClient.query<{ name: string; setting: string }>(`
        SELECT name, setting FROM pg_settings
        WHERE name IN (
          'max_connections','shared_buffers','work_mem','maintenance_work_mem','effective_cache_size',
          'wal_buffers','checkpoint_completion_target','max_wal_size','fsync','synchronous_commit',
          'full_page_writes','listen_addresses','port','default_transaction_isolation','jit','random_page_cost'
        ) ORDER BY name
      `);
      const pgSettings: Record<string, string> = {};
      for (const r of pgSettingsRes.rows) pgSettings[r.name] = r.setting;

      const sizesRes = await loadClient.query<{ table_name: string; total_bytes: string; table_bytes: string; index_bytes: string; est_rows: string }>(`
        SELECT c.relname AS table_name,
               pg_total_relation_size(c.oid)::text AS total_bytes,
               pg_table_size(c.oid)::text AS table_bytes,
               pg_indexes_size(c.oid)::text AS index_bytes,
               c.reltuples::bigint::text AS est_rows
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_total_relation_size(c.oid) > 0
        ORDER BY pg_total_relation_size(c.oid) DESC
      `);
      const idxRes = await loadClient.query<{ tablename: string; indexname: string; indexdef: string }>(`
        SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname
      `);
      const trigRes = await loadClient.query<{ table_name: string; trigger_name: string }>(`
        SELECT event_object_table AS table_name, trigger_name FROM information_schema.triggers
        WHERE trigger_schema = 'public' GROUP BY 1, 2 ORDER BY 1, 2
      `);
      const dbSizeRes = await loadClient.query<{ sz: string }>('SELECT pg_database_size(current_database())::text AS sz');
      const digest = await trackPhase('dataset_digest', async () => computeDatasetDigest(config));

      const manifest: LoadManifest = {
        generatedAt: new Date().toISOString(),
        seed,
        config,
        expectedCounts: expected,
        verifiedCounts,
        datasetDigestSha256: digest.sha256,
        pgVersion: pgVersionRes.rows[0]!.version,
        pgSettings,
        tableSizes: sizesRes.rows.map((r) => ({
          table: r.table_name,
          totalBytes: r.total_bytes,
          tableBytes: r.table_bytes,
          indexBytes: r.index_bytes,
          estRows: r.est_rows,
        })),
        indexes: idxRes.rows.map((r) => ({ table: r.tablename, indexName: r.indexname, indexDef: r.indexdef })),
        triggers: trigRes.rows.map((r) => ({ table: r.table_name, triggerName: r.trigger_name })),
        databaseSizeBytes: dbSizeRes.rows[0]!.sz,
        loadElapsedMs: round3(performance.now() - loadStart),
        loadPhaseMs: phaseMs,
        loadPeakRssBytes: process.memoryUsage().rss,
        cutoffs: { afterAuthorA, afterAuthorB, afterRetractA },
        target: { mode: target.mode, database: target.database, port: target.port, user: target.user },
      };
      ensureDirFor(outPath);
      writeFileSync(outPath, JSON.stringify(manifest, null, 2));
      console.log(`[load] DONE elapsed=${manifest.loadElapsedMs}ms dbBytes=${manifest.databaseSizeBytes} manifest=${outPath}`);
    } finally {
      loadClient.release();
    }
  } finally {
    await pool.end();
  }
}

interface ColdMeasurement {
  readonly profile: S5Profile;
  readonly latencyMs: number;
  readonly sqlCount: number;
  readonly rowCount: number;
  readonly error: string | null;
}

interface RawSeriesRecord {
  readonly order: number;
  readonly series: 1 | 2 | 3;
  readonly concurrency: 1 | 8;
  readonly profile: S5Profile;
  readonly summary: SeriesSummary;
  readonly latenciesMs: number[];
  readonly sqlCounts: number[];
  readonly errorMessages: string[];
}

async function runProfileOp(
  pool: Pool,
  profile: S5Profile,
  opIndex: number,
  seed: number,
  vertexCount: number,
  scope0: string,
  scope1: string,
  ids: S5SystemIdentities,
  contractVersion: string,
  cutoffs: LoadManifest['cutoffs'],
  workload: ReturnType<typeof buildWorkload>,
  pageLimit: number,
): Promise<{ latencyMs: number; sqlCount: number; rowCount: number }> {
  const t0 = performance.now();
  if (profile === 'uid_read') {
    const vIdx = workload.uidReadVertices[opIndex % workload.uidReadVertices.length]!;
    const uid = vertexUid(seed, vIdx, vertexCount);
    const scope = scopeOfVertex(vIdx, vertexCount) === 0 ? scope0 : scope1;
    const { result, sqlCount } = await withTransaction(pool, 'read', async (tx) => {
      const nodeRes = await tx.executor.query<{ id: string }>(
        'SELECT id::text FROM node WHERE uid = $1::uuid AND identity_scope = $2::uuid',
        [uid, scope],
      );
      if (nodeRes.rows.length === 0) return 0;
      const nodeId = Number(nodeRes.rows[0]!.id);
      const rows = await loadAssertions(tx.executor, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [nodeId], {
        validAt: S5_TIMESTAMPS.currentValidAt,
        recordedAt: cutoffs.afterRetractA.maxRecordedAt,
        contexts: [1],
        projectMergedSubjects: false,
      });
      return rows.filter((r) => r.selected).length;
    });
    return { latencyMs: round3(performance.now() - t0), sqlCount, rowCount: result };
  }

  if (profile === 'neighbors_page_50') {
    const vIdx = workload.neighborsPageVertices[opIndex % workload.neighborsPageVertices.length]!;
    const uid = vertexUid(seed, vIdx, vertexCount);
    const scope = scopeOfVertex(vIdx, vertexCount) === 0 ? scope0 : scope1;
    const edgeActive = activeExistenceSql('edge', 'e', [S5_EDGE_KIND], {
      validAt: S5_TIMESTAMPS.currentValidAt,
      recordedAt: cutoffs.afterRetractA.maxRecordedAt,
      contexts: [1],
      projectMergedSubjects: false,
    });
    const nodeActive = activeExistenceSql('vertex', 'nbr', [S5_NODE_KIND], {
      validAt: S5_TIMESTAMPS.currentValidAt,
      recordedAt: cutoffs.afterRetractA.maxRecordedAt,
      contexts: [1],
      projectMergedSubjects: false,
    });
    const { result, sqlCount } = await withTransaction(pool, 'read', async (tx) => {
      const page = await tx.executor.query<{ id: string; uid: string }>(
        `SELECT nbr.id::text, nbr.uid::text
         FROM node src
         JOIN edge e ON e.from_node = src.id AND e.entity_id = (SELECT id FROM entity WHERE name = $3 AND sort = 'edge')
         JOIN node nbr ON nbr.id = e.to_node
         WHERE src.uid = $1::uuid AND src.identity_scope = $2::uuid AND nbr.identity_scope = $2::uuid
           AND ${edgeActive} AND ${nodeActive}
         ORDER BY nbr.uid
         LIMIT $4::int`,
        [uid, scope, S5_EDGE_KIND, pageLimit],
      );
      if (page.rows.length === 0) return 0;
      const neighborIds = page.rows.map((r) => Number(r.id));
      const attrs = await loadAssertions(tx.executor, 'vertex', S5_NODE_KIND, ['title'], neighborIds, {
        validAt: S5_TIMESTAMPS.currentValidAt,
        recordedAt: cutoffs.afterRetractA.maxRecordedAt,
        contexts: [1],
        projectMergedSubjects: false,
      });
      return attrs.filter((r) => r.selected).length;
    });
    return { latencyMs: round3(performance.now() - t0), sqlCount, rowCount: result };
  }

  if (profile === 'two_hop_path') {
    const vIdx = workload.twoHopStartVertices[opIndex % workload.twoHopStartVertices.length]!;
    const uid = vertexUid(seed, vIdx, vertexCount);
    const scope = scopeOfVertex(vIdx, vertexCount) === 0 ? scope0 : scope1;
    const edge1Active = activeExistenceSql('edge', 'e1', [S5_EDGE_KIND], {
      validAt: S5_TIMESTAMPS.currentValidAt,
      recordedAt: cutoffs.afterRetractA.maxRecordedAt,
      contexts: [1],
      projectMergedSubjects: false,
    });
    const edge2Active = activeExistenceSql('edge', 'e2', [S5_EDGE_KIND], {
      validAt: S5_TIMESTAMPS.currentValidAt,
      recordedAt: cutoffs.afterRetractA.maxRecordedAt,
      contexts: [1],
      projectMergedSubjects: false,
    });
    const dstActive = activeExistenceSql('vertex', 'dst', [S5_NODE_KIND], {
      validAt: S5_TIMESTAMPS.currentValidAt,
      recordedAt: cutoffs.afterRetractA.maxRecordedAt,
      contexts: [1],
      projectMergedSubjects: false,
    });
    const { result, sqlCount } = await withTransaction(pool, 'read', async (tx) => {
      const paths = await tx.executor.query<{ mid_uid: string; dst_uid: string }>(
        `WITH ek AS (SELECT id FROM entity WHERE name = $3 AND sort = 'edge')
         SELECT mid.uid::text AS mid_uid, dst.uid::text AS dst_uid
         FROM node src
         JOIN edge e1 ON e1.from_node = src.id AND e1.entity_id = (SELECT id FROM ek)
         JOIN node mid ON mid.id = e1.to_node AND mid.identity_scope = $2::uuid
         JOIN edge e2 ON e2.from_node = mid.id AND e2.entity_id = (SELECT id FROM ek)
         JOIN node dst ON dst.id = e2.to_node AND dst.identity_scope = $2::uuid AND dst.id <> src.id
         WHERE src.uid = $1::uuid AND src.identity_scope = $2::uuid
           AND ${edge1Active} AND ${edge2Active} AND ${dstActive}
         LIMIT 50`,
        [uid, scope, S5_EDGE_KIND],
      );
      return paths.rows.length;
    });
    return { latencyMs: round3(performance.now() - t0), sqlCount, rowCount: result };
  }

  if (profile === 'historical_slice') {
    const vIdx = workload.historicalSliceVertices[opIndex % workload.historicalSliceVertices.length]!;
    const uid = vertexUid(seed, vIdx, vertexCount);
    const scope = scopeOfVertex(vIdx, vertexCount) === 0 ? scope0 : scope1;
    const { result, sqlCount } = await withTransaction(pool, 'read', async (tx) => {
      const nodeRes = await tx.executor.query<{ id: string }>(
        'SELECT id::text FROM node WHERE uid = $1::uuid AND identity_scope = $2::uuid',
        [uid, scope],
      );
      if (nodeRes.rows.length === 0) return 0;
      const nodeId = Number(nodeRes.rows[0]!.id);
      const rows = await loadAssertions(tx.executor, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [nodeId], {
        validAt: S5_TIMESTAMPS.sliceAfterB,
        recordedAt: cutoffs.afterAuthorB.maxRecordedAt,
        contexts: [1],
        projectMergedSubjects: false,
      });
      return rows.filter((r) => r.selected).length;
    });
    return { latencyMs: round3(performance.now() - t0), sqlCount, rowCount: result };
  }

  // batch_100_with_retract: real writeAssertions call with 50 asserts + 50 retracts (100 assertions total) spread across reserved targets.
  const { result, sqlCount } = await withTransaction(pool, 'write', async (tx) => {
    const startOffset = (opIndex * S5_BATCH_SIZE) % workload.writeTargetVertices.length;
    const targetIndices = workload.writeTargetVertices.slice(startOffset, startOffset + S5_BATCH_SIZE);
    const targetUids = targetIndices.map((idx) => vertexUid(seed, idx, vertexCount));
    const nodeRows = await tx.executor.query<{ id: string; uid: string }>(
      'SELECT id::text, uid::text FROM node WHERE uid = ANY($1::uuid[])',
      [targetUids],
    );
    const idByUid = new Map(nodeRows.rows.map((r) => [r.uid, r.id]));
    bindWriteCapability(tx.executor, {
      sourceUid: ids.writerSourceUid,
      principalUid: ids.writerAuthorUid,
      operationUid: ids.writeOperationUid,
      productUid: ids.productUid,
      context: 1,
      contractVersion,
      scope: ids.productUid,
      capability: 's5-bench',
      permissions: [{ kind: S5_NODE_KIND, properties: ['title'], assert: true, retractOwn: true }],
    });
    const baseMs = Date.parse(S5_TIMESTAMPS.writerBaseValidFrom);
    const validFrom = new Date(baseMs + opIndex * 1000).toISOString();
    const inputs: AssertionInput[] = [];
    for (let i = 0; i < S5_BATCH_SIZE; i++) {
      const uid = targetUids[i]!;
      const subjectId = idByUid.get(uid);
      if (!subjectId) throw new Error(`missing write target ${uid}`);
      if (i < S5_BATCH_SIZE / 2) {
        inputs.push({
          sort: 'vertex',
          kind: S5_NODE_KIND,
          subjectId,
          property: 'title',
          operation: 'assert',
          value: `w-${opIndex}-${i}`,
          validFrom,
          append: true,
        });
      } else {
        inputs.push({
          sort: 'vertex',
          kind: S5_NODE_KIND,
          subjectId,
          property: 'title',
          operation: 'retract',
          validFrom,
        });
      }
    }
    const written = await writeAssertions(tx.executor, S5_CONTRACT, inputs, 1);
    return written.length;
  });
  return { latencyMs: round3(performance.now() - t0), sqlCount, rowCount: result };
}

async function runBatch(
  pool: Pool,
  profile: S5Profile,
  concurrency: 1 | 8,
  count: number,
  startOpIndex: number,
  seed: number,
  vertexCount: number,
  scope0: string,
  scope1: string,
  ids: S5SystemIdentities,
  contractVersion: string,
  cutoffs: LoadManifest['cutoffs'],
  workload: ReturnType<typeof buildWorkload>,
): Promise<{
  latenciesMs: number[];
  sqlCounts: number[];
  elapsedMs: number;
  errors: number;
  timeouts: number;
  errorMessages: string[];
}> {
  const latenciesMs: number[] = [];
  const sqlCounts: number[] = [];
  const errorMessages: string[] = [];
  let errors = 0;
  let timeouts = 0;
  let nextIdx = 0;
  const wallStart = performance.now();

  const worker = async (): Promise<void> => {
    while (true) {
      const local = nextIdx++;
      if (local >= count) return;
      try {
        const op = await runProfileOp(
          pool, profile, startOpIndex + local, seed, vertexCount, scope0, scope1,
          ids, contractVersion, cutoffs, workload, S5_PAGE_SIZE,
        );
        latenciesMs.push(op.latencyMs);
        sqlCounts.push(op.sqlCount);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/timeout/i.test(msg)) timeouts++;
        else errors++;
        if (errorMessages.length < 20) errorMessages.push(msg);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return {
    latenciesMs,
    sqlCounts,
    elapsedMs: round3(performance.now() - wallStart),
    errors,
    timeouts,
    errorMessages,
  };
}

async function commandMeasure(flags: ReadonlyMap<string, string>): Promise<void> {
  const target = validatedTarget(flags);
  const manifestPath = requireFlag(flags, 'manifest');
  const outRawPath = requireFlag(flags, 'out-raw');
  const outSummaryPath = requireFlag(flags, 'out-summary');
  const outCsvPath = requireFlag(flags, 'out-csv');
  const warmupCount = parseIntFlag(flags, 'warmup', S5_WARMUP_COUNT);
  const measureCount = parseIntFlag(flags, 'measure', S5_MEASURE_COUNT);

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as LoadManifest;
  const { seed, config, cutoffs } = manifest;
  const ids = buildS5Identities(seed);
  const scope0 = scopeUid(seed, 0);
  const scope1 = scopeUid(seed, 1);
  const workload = buildWorkload(config, Math.max(warmupCount + measureCount, 220));
  const contractVersion = preparePublicationContract(S5_CONTRACT).version;
  const runOrder = buildInterleavedRunOrder();

  const pool = new Pool({
    host: target.host,
    port: target.port,
    database: target.database,
    user: target.user,
    max: S5_POOL_MAX,
    connectionTimeoutMillis: 30_000,
    statement_timeout: 60_000,
  });

  try {
    // 1. Verify isolation and logical counts match manifest before any measurement.
    const checkClient = await pool.connect();
    try {
      const counts = await checkClient.query<{ metric: string; val: string }>(`
        SELECT 'logical_vertices' AS metric, count(*)::text AS val FROM node n JOIN entity e ON e.id = n.entity_id WHERE e.name = $1
        UNION ALL SELECT 'logical_edges', count(*)::text FROM edge ed JOIN entity e ON e.id = ed.entity_id WHERE e.name = $2
      `, [S5_NODE_KIND, S5_EDGE_KIND]);
      const byName = new Map(counts.rows.map((r) => [r.metric, Number(r.val)]));
      if (byName.get('logical_vertices') !== config.vertexCount || byName.get('logical_edges') !== config.edgeCount) {
        throw new Error(`pre-measure count check failed: got ${JSON.stringify(Object.fromEntries(byName))}`);
      }
      console.log(`[measure] pre-check OK: vertices=${byName.get('logical_vertices')} edges=${byName.get('logical_edges')}`);
    } finally {
      checkClient.release();
    }

    // 2. Cold first call per profile (recorded separately before warmups).
    const cold: ColdMeasurement[] = [];
    for (const profile of ['uid_read', 'neighbors_page_50', 'two_hop_path', 'historical_slice', 'batch_100_with_retract'] as const) {
      try {
        const res = await runProfileOp(
          pool, profile, 0, seed, config.vertexCount, scope0, scope1,
          ids, contractVersion, cutoffs, workload, S5_PAGE_SIZE,
        );
        cold.push({ profile, latencyMs: res.latencyMs, sqlCount: res.sqlCount, rowCount: res.rowCount, error: null });
        console.log(`[measure] cold ${profile}: ${res.latencyMs} ms, sql=${res.sqlCount}, rows=${res.rowCount}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cold.push({ profile, latencyMs: 0, sqlCount: 0, rowCount: 0, error: msg });
        console.log(`[measure] cold ${profile}: ERROR ${msg}`);
      }
    }

    // 3. Page size 5 vs 50 SQL count & plan check (S5 invariant).
    const pageCompare = {
      page5: await runProfileOp(
        pool, 'neighbors_page_50', 1, seed, config.vertexCount, scope0, scope1,
        ids, contractVersion, cutoffs, workload, S5_PAGE_COMPARE_SIZE,
      ),
      page50: await runProfileOp(
        pool, 'neighbors_page_50', 1, seed, config.vertexCount, scope0, scope1,
        ids, contractVersion, cutoffs, workload, S5_PAGE_SIZE,
      ),
      plans: await withTransaction(pool, 'read', async (tx) => {
        const vIdx = workload.neighborsPageVertices[1]!;
        const uid = vertexUid(seed, vIdx, config.vertexCount);
        const scope = scopeOfVertex(vIdx, config.vertexCount) === 0 ? scope0 : scope1;
        const edgeActive = activeExistenceSql('edge', 'e', [S5_EDGE_KIND], {
          validAt: S5_TIMESTAMPS.currentValidAt,
          recordedAt: cutoffs.afterRetractA.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const nodeActive = activeExistenceSql('vertex', 'nbr', [S5_NODE_KIND], {
          validAt: S5_TIMESTAMPS.currentValidAt,
          recordedAt: cutoffs.afterRetractA.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const sql = `EXPLAIN (FORMAT JSON)
          SELECT nbr.id::text, nbr.uid::text
          FROM node src
          JOIN edge e ON e.from_node = src.id AND e.entity_id = (SELECT id FROM entity WHERE name = $3 AND sort = 'edge')
          JOIN node nbr ON nbr.id = e.to_node
          WHERE src.uid = $1::uuid AND src.identity_scope = $2::uuid AND nbr.identity_scope = $2::uuid
            AND ${edgeActive} AND ${nodeActive}
          ORDER BY nbr.uid
          LIMIT $4::int`;
        const p5 = await tx.executor.query<{ 'QUERY PLAN': unknown }>(sql, [uid, scope, S5_EDGE_KIND, S5_PAGE_COMPARE_SIZE]);
        const p50 = await tx.executor.query<{ 'QUERY PLAN': unknown }>(sql, [uid, scope, S5_EDGE_KIND, S5_PAGE_SIZE]);
        const stripCosts = (node: unknown): unknown => {
          if (Array.isArray(node)) return node.map(stripCosts);
          if (node && typeof node === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(node)) {
              if (k === 'Startup Cost' || k === 'Total Cost' || k === 'Plan Rows' || k === 'Plan Width') continue;
              out[k] = stripCosts(v);
            }
            return out;
          }
          return node;
        };
        const shape5 = JSON.stringify(stripCosts(p5.rows[0]?.['QUERY PLAN']));
        const shape50 = JSON.stringify(stripCosts(p50.rows[0]?.['QUERY PLAN']));
        return { samePlanShape: shape5 === shape50, page5Plan: p5.rows[0]?.['QUERY PLAN'], page50Plan: p50.rows[0]?.['QUERY PLAN'] };
      }).then((r) => r.result),
    };
    console.log(`[measure] page compare: p5 sql=${pageCompare.page5.sqlCount} rows=${pageCompare.page5.rowCount} | p50 sql=${pageCompare.page50.sqlCount} rows=${pageCompare.page50.rowCount} | samePlanShape=${pageCompare.plans.samePlanShape}`);

    // 4. Interleaved 3 series × concurrency [1, 8] × 5 profiles (20 warmups + 200 measured).
    const seriesRecords: RawSeriesRecord[] = [];
    let globalWriteSeq = 10;
    for (const slot of runOrder) {
      const baseIndex = slot.profile === 'batch_100_with_retract' ? globalWriteSeq : slot.series * 100;
      if (slot.profile === 'batch_100_with_retract') globalWriteSeq += warmupCount + measureCount;
      await runBatch(
        pool, slot.profile, slot.concurrency, warmupCount, baseIndex, seed, config.vertexCount,
        scope0, scope1, ids, contractVersion, cutoffs, workload,
      );
      const batch = await runBatch(
        pool, slot.profile, slot.concurrency, measureCount, baseIndex + warmupCount, seed, config.vertexCount,
        scope0, scope1, ids, contractVersion, cutoffs, workload,
      );
      const summary = summarizeSeries(batch.latenciesMs, batch.sqlCounts, batch.elapsedMs, batch.errors, batch.timeouts);
      seriesRecords.push({
        order: slot.order,
        series: slot.series,
        concurrency: slot.concurrency,
        profile: slot.profile,
        summary,
        latenciesMs: batch.latenciesMs,
        sqlCounts: batch.sqlCounts,
        errorMessages: batch.errorMessages,
      });
      console.log(
        `[measure] #${String(slot.order).padStart(2, '0')} s${slot.series} c${slot.concurrency} ${slot.profile}: ` +
        `p50=${summary.p50Ms}ms p95=${summary.p95Ms}ms p99=${summary.p99Ms}ms rps=${summary.reqPerSec} sqlAvg=${summary.sqlAvg} err=${summary.errors} to=${summary.timeouts}`,
      );
    }

    // 5. Aggregate median of 3 series per (profile, concurrency).
    const groups: {
      profile: S5Profile;
      concurrency: 1 | 8;
      seriesP50Ms: number[];
      seriesP95Ms: number[];
      seriesP99Ms: number[];
      seriesReqPerSec: number[];
      medianP50Ms: number;
      medianP95Ms: number;
      medianP99Ms: number;
      medianReqPerSec: number;
      totalErrors: number;
      totalTimeouts: number;
      sqlAvg: number;
    }[] = [];
    for (const profile of ['uid_read', 'neighbors_page_50', 'two_hop_path', 'historical_slice', 'batch_100_with_retract'] as const) {
      for (const concurrency of [1, 8] as const) {
        const matched = seriesRecords.filter((r) => r.profile === profile && r.concurrency === concurrency);
        groups.push({
          profile,
          concurrency,
          seriesP50Ms: matched.map((r) => r.summary.p50Ms),
          seriesP95Ms: matched.map((r) => r.summary.p95Ms),
          seriesP99Ms: matched.map((r) => r.summary.p99Ms),
          seriesReqPerSec: matched.map((r) => r.summary.reqPerSec),
          medianP50Ms: median(matched.map((r) => r.summary.p50Ms)),
          medianP95Ms: median(matched.map((r) => r.summary.p95Ms)),
          medianP99Ms: median(matched.map((r) => r.summary.p99Ms)),
          medianReqPerSec: median(matched.map((r) => r.summary.reqPerSec)),
          totalErrors: matched.reduce((acc, r) => acc + r.summary.errors, 0),
          totalTimeouts: matched.reduce((acc, r) => acc + r.summary.timeouts, 0),
          sqlAvg: round3(matched.reduce((acc, r) => acc + r.summary.sqlAvg, 0) / matched.length),
        });
      }
    }

    const summaryDoc = {
      generatedAt: new Date().toISOString(),
      seed,
      config,
      poolMax: S5_POOL_MAX,
      warmupCount,
      measureCount,
      quantileMethod: 'nearest-rank',
      interleavedRunOrder: runOrder,
      cold,
      pageCompare,
      groups,
      peakRssBytes: process.memoryUsage().rss,
    };

    const rawDoc = {
      ...summaryDoc,
      series: seriesRecords,
    };

    const csvLines = [
      'order,series,concurrency,profile,count,errors,timeouts,elapsed_ms,req_per_sec,min_ms,mean_ms,p50_ms,p95_ms,p99_ms,max_ms,sql_total,sql_min,sql_avg,sql_max',
      ...seriesRecords.map((r) => [
        r.order, r.series, r.concurrency, r.profile,
        r.summary.count, r.summary.errors, r.summary.timeouts, r.summary.elapsedMs,
        r.summary.reqPerSec, r.summary.minMs, r.summary.meanMs,
        r.summary.p50Ms, r.summary.p95Ms, r.summary.p99Ms, r.summary.maxMs,
        r.summary.sqlTotal, r.summary.sqlMin, r.summary.sqlAvg, r.summary.sqlMax,
      ].join(',')),
    ];

    ensureDirFor(outRawPath);
    ensureDirFor(outSummaryPath);
    ensureDirFor(outCsvPath);
    writeFileSync(outRawPath, JSON.stringify(rawDoc, null, 2));
    writeFileSync(outSummaryPath, JSON.stringify(summaryDoc, null, 2));
    writeFileSync(outCsvPath, csvLines.join('\n') + '\n');
    console.log(`[measure] DONE raw=${outRawPath} summary=${outSummaryPath} csv=${outCsvPath}`);
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === 'verify-determinism') {
    const seed = parseIntFlag(flags, 'seed', S5_SEED);
    const vertexCount = parseIntFlag(flags, 'vertices', S5_VERTEX_COUNT);
    const edgeCount = parseIntFlag(flags, 'edges', S5_EDGE_COUNT);
    const a = computeDatasetDigest({ seed, vertexCount, edgeCount });
    const b = computeDatasetDigest({ seed, vertexCount, edgeCount });
    if (a.sha256 !== b.sha256) throw new Error('NONDETERMINISTIC generator output!');
    console.log(JSON.stringify({ ok: true, seed, vertexCount, edgeCount, sha256: a.sha256, counts: a.counts }, null, 2));
    return;
  }
  if (command === 'load') {
    await commandLoad(flags);
    return;
  }
  if (command === 'measure') {
    await commandMeasure(flags);
    return;
  }
  throw new Error(`unknown command "${command}" (expected verify-determinism | load | measure)`);
}

await main();
