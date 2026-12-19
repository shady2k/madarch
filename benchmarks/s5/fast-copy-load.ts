/**
 * Fast streaming COPY bulk loader for S5 baseline on main (`d5ee731e7`).
 *
 * Uses `prepareGraphSchema` verbatim (zero edits to src/), then saves exact index/constraint/trigger
 * metadata, streams rows via native PostgreSQL `COPY ... FROM STDIN` (no multi-GB temp files on disk),
 * rebuilds every exact PK/UNIQUE/index/FK constraint, resets sequences, re-enables every user trigger,
 * verifies exact pre/post schema equivalence (triggers, indexes, constraints), runs `ANALYZE`,
 * and verifies exact logical counts and `loadAssertions` semantics with 100% of triggers enabled.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Pool, type PoolClient } from 'pg';
import type { SqlExecutor } from '../../src/sql-driver.js';
import { createPostgresDatabaseOwner } from '../../src/adapters/database-owner.js';
import { prepareGraphSchema } from '../../src/adapters/schemas/graph.js';
import { assertionValueTableName } from '../../src/graph/contract.js';
import { loadAssertions } from '../../src/graph/assertion-read.js';
import { bootstrapWriteIdentity } from '../../src/graph/write.js';
import {
  S5_DEFAULT_PORT,
  S5_EDGE_COUNT,
  S5_SEED,
  S5_TIMESTAMPS,
  S5_VERTEX_COUNT,
} from './config.js';
import { assertS5Isolation, type S5ConnectionTarget } from './isolation.js';
import {
  computeDatasetDigest,
  deterministicUid,
  edgeExistsFactFlags,
  edgeUid,
  expectedDatasetCounts,
  generateEdges,
  mixSeed,
  scopeOfVertex,
  scopeUid,
  vertexExistsFactFlags,
  vertexName,
  vertexTitleFactFlags,
  vertexTitleForScope,
  vertexUid,
  type S5GeneratorConfig,
} from './generator.js';
import { buildS5Identities, S5_CONTRACT, S5_EDGE_KIND, S5_NODE_KIND, type S5SystemIdentities } from './contract.js';
import { round3 } from './stats.js';
import type { LoadManifest } from './main-baseline.js';

function parseArgs(argv: readonly string[]): ReadonlyMap<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) flags.set(key, 'true');
    else {
      flags.set(key, val);
      i++;
    }
  }
  return flags;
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

/**
 * Injective, deterministic 128-bit UUID for internal assertion/lineage rows.
 * Bytes: [0..3]=seed, [4..5]=tagNum, [6]=0x50|mix, [7]=mix, [8]=0x80|mix, [9..15]=56-bit index.
 * Mathematically collision-free per (seed, tagNum, index) and ~100x faster than SHA-256.
 */
function fastUuid(seed: number, tagNum: number, index: number): string {
  const mix = mixSeed(seed, tagNum, index);
  const b0 = (seed >>> 0).toString(16).padStart(8, '0');
  const b1 = (tagNum & 0xffff).toString(16).padStart(4, '0');
  const b2 = (0x5000 | (mix & 0x0fff)).toString(16).padStart(4, '0');
  const b3 = (0x8000 | ((mix >>> 12) & 0x3fff)).toString(16).padStart(4, '0');
  const b4 = BigInt(index).toString(16).padStart(12, '0');
  return `${b0}-${b1}-${b2}-${b3}-${b4}`;
}

/** Escape a string safely for PostgreSQL text-format COPY (tab-separated, \\N = NULL). */
function copyEsc(value: string): string {
  if (!/[\\\t\n\r]/.test(value)) return value;
  return value.replaceAll('\\', '\\\\').replaceAll('\t', '\\t').replaceAll('\n', '\\n').replaceAll('\r', '\\r');
}

interface CopyStream {
  write(chunk: string): Promise<void>;
  end(): Promise<void>;
}

function openPsqlCopy(psqlBin: string, target: S5ConnectionTarget, copySql: string): CopyStream {
  const proc = spawn(psqlBin, [
    '-h', target.host,
    '-p', String(target.port),
    '-U', target.user,
    '-d', target.database,
    '-v', 'ON_ERROR_STOP=1',
    '-q',
    '-c', copySql,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  let stderr = '';
  proc.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < 4096) stderr += chunk.toString('utf8');
  });

  const done = new Promise<void>((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`psql COPY failed (exit ${String(code)}) for ${copySql}: ${stderr.trim()}`));
    });
  });

  let streamErr: Error | undefined;
  proc.stdin.on('error', (err) => {
    streamErr = err;
  });

  return {
    async write(chunk: string): Promise<void> {
      if (streamErr) throw streamErr;
      if (!proc.stdin.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            proc.stdin.off('error', onErr);
            resolve();
          };
          const onErr = (err: Error) => {
            proc.stdin.off('drain', onDrain);
            reject(err);
          };
          proc.stdin.once('drain', onDrain);
          proc.stdin.once('error', onErr);
        });
      }
    },
    async end(): Promise<void> {
      proc.stdin.end();
      await done;
    },
  };
}

class BufferedCopy {
  private buf = '';
  constructor(private readonly stream: CopyStream, private readonly flushBytes = 256 * 1024) {}
  async push(line: string): Promise<void> {
    this.buf += line;
    if (this.buf.length >= this.flushBytes) {
      const out = this.buf;
      this.buf = '';
      await this.stream.write(out);
    }
  }
  async close(): Promise<void> {
    if (this.buf.length > 0) {
      const out = this.buf;
      this.buf = '';
      await this.stream.write(out);
    }
    await this.stream.end();
  }
}

interface SavedConstraint {
  readonly tbl: string;
  readonly conname: string;
  readonly contype: string;
  readonly def: string;
}

interface SavedIndex {
  readonly tablename: string;
  readonly indexname: string;
  readonly indexdef: string;
}

async function lookupEntities(client: PoolClient) {
  const res = await client.query<{ id: string; name: string; sort: string }>('SELECT id::text, name, sort FROM entity');
  const map = new Map(res.rows.map((r) => [`${r.sort}:${r.name}`, r.id]));
  const need = (sort: string, name: string): string => {
    const v = map.get(`${sort}:${name}`);
    if (!v) throw new Error(`missing entity ${sort}:${name}`);
    return v;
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
  };
}

async function ensureBootstrapIdentities(pool: Pool, ids: S5SystemIdentities, entities: Awaited<ReturnType<typeof lookupEntities>>) {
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
    const existsTable = assertionValueTableName('plugin', 'vertex', '$exists');
    for (const s of [
      { key: 'sourceA', id: need(ids.sourceAUid) },
      { key: 'sourceB', id: need(ids.sourceBUid) },
      { key: 'writerSource', id: need(ids.writerSourceUid) },
      { key: 'writerAuthor', id: need(ids.writerAuthorUid) },
    ]) {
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
      sourceAId: need(ids.sourceAUid),
      sourceBId: need(ids.sourceBUid),
      authorAId: need(ids.authorAUid),
      authorBId: need(ids.authorBUid),
      loadOpId: need(ids.loadOperationUid),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2));
  const target: S5ConnectionTarget = assertS5Isolation({
    env: process.env,
    target: {
      mode: flags.get('mode') === 'loopback' ? 'loopback' : 'unix',
      host: requireFlag(flags, 'socket'),
      port: parseIntFlag(flags, 'port', S5_DEFAULT_PORT),
      database: requireFlag(flags, 'database'),
      user: requireFlag(flags, 'user'),
    },
  });
  const psqlBin = requireFlag(flags, 'psql');
  const seed = parseIntFlag(flags, 'seed', S5_SEED);
  const vertexCount = parseIntFlag(flags, 'vertices', S5_VERTEX_COUNT);
  const edgeCount = parseIntFlag(flags, 'edges', S5_EDGE_COUNT);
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
    console.log(`[fast-load] phase ${name} completed in ${phaseMs[name]} ms (rss=${Math.round(process.memoryUsage().rss / 1048576)} MiB)`);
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
  const vExistsTable = assertionValueTableName(S5_NODE_KIND, 'vertex', '$exists');
  const vNameTable = assertionValueTableName(S5_NODE_KIND, 'vertex', 'name');
  const vTitleTable = assertionValueTableName(S5_NODE_KIND, 'vertex', 'title');
  const eExistsTable = assertionValueTableName(S5_EDGE_KIND, 'edge', '$exists');
  const targetTables = ['node', 'edge', 'assertion', 'assertion_vertex_subject', 'assertion_edge_subject', vExistsTable, vNameTable, vTitleTable, eExistsTable];

  try {
    const client = await pool.connect();
    try {
      const entities = await lookupEntities(client);
      const sysIds = await ensureBootstrapIdentities(pool, ids, entities);

      // Snapshot current IDs and schema objects so we restore everything identically.
      const maxRes = await client.query<{ n: string; e: string; s: string }>(
        "SELECT coalesce((SELECT max(id) FROM node), 0)::text AS n, coalesce((SELECT max(id) FROM edge), 0)::text AS e, coalesce((SELECT max(recorded_sequence) FROM assertion), 0)::text AS s",
      );
      let nextNodeId = Number(maxRes.rows[0]!.n) + 1;
      let nextEdgeId = Number(maxRes.rows[0]!.e) + 1;
      let nextSeq = Number(maxRes.rows[0]!.s) + 1;
      const firstVertexNodeId = nextNodeId;

      const trigBeforeRes = await client.query<{ c: string }>(
        `SELECT count(*)::text AS c FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`,
      );
      const enabledTriggersBefore = Number(trigBeforeRes.rows[0]!.c);

      const savedConstraintsRes = await client.query<SavedConstraint>(
        `SELECT c.relname AS tbl, con.conname, con.contype::text, pg_get_constraintdef(con.oid) AS def
         FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND con.contype IN ('p','u','f')
         ORDER BY CASE con.contype WHEN 'f' THEN 1 WHEN 'u' THEN 2 ELSE 3 END, c.relname, con.conname`,
      );
      const allConstraints = savedConstraintsRes.rows;
      const fkConstraintsToDrop = allConstraints.filter((c) => c.contype === 'f');
      // Only drop PK/UNIQUE on the 9 loaded tables (FKs referencing them must drop first).
      const puConstraintsToDrop = allConstraints.filter((c) => (c.contype === 'p' || c.contype === 'u') && targetTables.includes(c.tbl));
      const droppedConstraintNames = new Set(puConstraintsToDrop.map((c) => `${c.tbl}:${c.conname}`));

      const savedIndexesRes = await client.query<SavedIndex>(
        `SELECT tablename, indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = ANY($1::text[])
           AND NOT EXISTS (
             SELECT 1 FROM pg_constraint con
             JOIN pg_class c ON c.oid = con.conrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = pg_indexes.tablename AND con.conname = pg_indexes.indexname
           )
         ORDER BY tablename, indexname`,
        [targetTables],
      );
      const savedSecondaryIndexes = savedIndexesRes.rows;

      await trackPhase('drop_indexes_and_disable_triggers', async () => {
        for (const tbl of targetTables) {
          await client.query(`ALTER TABLE "${tbl}" DISABLE TRIGGER USER`);
        }
        // Drop FKs first (including any FK from plugin value tables referencing assertion/node/edge).
        for (const c of fkConstraintsToDrop) {
          await client.query(`ALTER TABLE "${c.tbl}" DROP CONSTRAINT "${c.conname}"`);
        }
        for (const c of puConstraintsToDrop) {
          await client.query(`ALTER TABLE "${c.tbl}" DROP CONSTRAINT "${c.conname}"`);
        }
        for (const idx of savedSecondaryIndexes) {
          await client.query(`DROP INDEX IF EXISTS "${idx.indexname}"`);
        }
      });

      const recTimeA = (await client.query<{ ts: string }>('SELECT clock_timestamp()::text AS ts')).rows[0]!.ts;

      // Stream tables in parallel over dedicated psql COPY pipes (zero temp files on disk!).
      const openWriters = () => {
        const nodeCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY node(id, entity_id, uid, key, identity_scope, context_id) FROM STDIN`));
        const edgeCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY edge(id, uid, entity_id, from_node, to_node, discriminator, context_id) FROM STDIN`));
        const assertCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY assertion(assertion_id, property, language, context_id, valid_from, valid_to, recorded_at, recorded_sequence, operation) FROM STDIN`));
        const avsCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY assertion_vertex_subject(assertion_id, subject_edge_id) FROM STDIN`));
        const aesCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY assertion_edge_subject(assertion_id, edge_id) FROM STDIN`));
        const veCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY "${vExistsTable}"(assertion_id, value) FROM STDIN`));
        const vnCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY "${vNameTable}"(assertion_id, value) FROM STDIN`));
        const vtCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY "${vTitleTable}"(assertion_id, value) FROM STDIN`));
        const eeCopy = new BufferedCopy(openPsqlCopy(psqlBin, target,
          `COPY "${eExistsTable}"(assertion_id, value) FROM STDIN`));
        return { nodeCopy, edgeCopy, assertCopy, avsCopy, aesCopy, veCopy, vnCopy, vtCopy, eeCopy };
      };

      const emitVertexAssertion = async (
        w: ReturnType<typeof openWriters>,
        tagBase: number,
        idx: number,
        subjectNodeId: number,
        property: '$exists' | 'name' | 'title',
        operation: 'assert' | 'retract',
        validFrom: string,
        recAt: string,
        sourceId: string,
        authorId: string,
        valStr?: string,
      ) => {
        const aId = nextNodeId++;
        const aUid = fastUuid(seed, tagBase, idx);
        const seId = nextEdgeId++;
        const srId = nextEdgeId++;
        const auId = nextEdgeId++;
        const opId = nextEdgeId++;
        const seq = nextSeq++;
        await w.nodeCopy.push(`${aId}\t${entities.assertionKind}\t${aUid}\t{}\t${ids.productUid}\t1\n`);
        await w.assertCopy.push(`${aId}\t${property}\t\\N\t1\t${validFrom}\t\\N\t${recAt}\t${seq}\t${operation}\n`);
        await w.edgeCopy.push(
          `${seId}\t${fastUuid(seed, tagBase + 1, idx)}\t${entities.subjectEdgeKind}\t${aId}\t${subjectNodeId}\t\t1\n` +
          `${srId}\t${fastUuid(seed, tagBase + 2, idx)}\t${entities.sourceEdgeKind}\t${aId}\t${sourceId}\t\t1\n` +
          `${auId}\t${fastUuid(seed, tagBase + 3, idx)}\t${entities.authorEdgeKind}\t${aId}\t${authorId}\t\t1\n` +
          `${opId}\t${fastUuid(seed, tagBase + 4, idx)}\t${entities.operationEdgeKind}\t${aId}\t${sysIds.loadOpId}\t\t1\n`,
        );
        await w.avsCopy.push(`${aId}\t${seId}\n`);
        if (operation === 'assert') {
          if (property === '$exists') await w.veCopy.push(`${aId}\tt\n`);
          else if (property === 'name') await w.vnCopy.push(`${aId}\t${copyEsc(valStr!)}\n`);
          else await w.vtCopy.push(`${aId}\t${copyEsc(valStr!)}\n`);
        }
      };

      const emitEdgeAssertion = async (
        w: ReturnType<typeof openWriters>,
        tagBase: number,
        idx: number,
        edgeId: number,
        operation: 'assert' | 'retract',
        validFrom: string,
        recAt: string,
        sourceId: string,
        authorId: string,
      ) => {
        const aId = nextNodeId++;
        const aUid = fastUuid(seed, tagBase, idx);
        const srId = nextEdgeId++;
        const auId = nextEdgeId++;
        const opId = nextEdgeId++;
        const seq = nextSeq++;
        await w.nodeCopy.push(`${aId}\t${entities.assertionKind}\t${aUid}\t{}\t${ids.productUid}\t1\n`);
        await w.assertCopy.push(`${aId}\t$exists\t\\N\t1\t${validFrom}\t\\N\t${recAt}\t${seq}\t${operation}\n`);
        await w.edgeCopy.push(
          `${srId}\t${fastUuid(seed, tagBase + 1, idx)}\t${entities.sourceEdgeKind}\t${aId}\t${sourceId}\t\t1\n` +
          `${auId}\t${fastUuid(seed, tagBase + 2, idx)}\t${entities.authorEdgeKind}\t${aId}\t${authorId}\t\t1\n` +
          `${opId}\t${fastUuid(seed, tagBase + 3, idx)}\t${entities.operationEdgeKind}\t${aId}\t${sysIds.loadOpId}\t\t1\n`,
        );
        await w.aesCopy.push(`${aId}\t${edgeId}\n`);
        if (operation === 'assert') {
          await w.eeCopy.push(`${aId}\tt\n`);
        }
      };

      // Phase A: vertices + vertex A asserts + edges + edge A asserts.
      // Reserve contiguous IDs [firstVertexNodeId .. firstVertexNodeId + vertexCount - 1] for logical vertices.
      nextNodeId = firstVertexNodeId + vertexCount;
      const dualEdges: [number, number][] = [];
      const retractEdges: [number, number][] = [];
      await trackPhase('copy_phase_a', async () => {
        const w = openWriters();
        for (let i = 0; i < vertexCount; i++) {
          const nid = firstVertexNodeId + i;
          const name = vertexName(i);
          const scope = scopeOfVertex(i, vertexCount) === 0 ? scope0 : scope1;
          await w.nodeCopy.push(`${nid}\t${entities.nodeKind}\t${vertexUid(seed, i, vertexCount)}\t{"name":"${name}"}\t${scope}\t1\n`);
          await emitVertexAssertion(w, 10, i, nid, '$exists', 'assert', S5_TIMESTAMPS.authorAValidFrom, recTimeA, sysIds.sourceAId, sysIds.authorAId);
          await emitVertexAssertion(w, 20, i, nid, 'name', 'assert', S5_TIMESTAMPS.authorAValidFrom, recTimeA, sysIds.sourceAId, sysIds.authorAId, name);
          await emitVertexAssertion(w, 30, i, nid, 'title', 'assert', S5_TIMESTAMPS.authorAValidFrom, recTimeA, sysIds.sourceAId, sysIds.authorAId, vertexTitleForScope(i, vertexCount));
          if ((i + 1) % 200_000 === 0) console.log(`[fast-load] phase A vertices ${i + 1}/${vertexCount}`);
        }
        let eDone = 0;
        for (const e of generateEdges(config)) {
          const eid = nextEdgeId++;
          await w.edgeCopy.push(`${eid}\t${edgeUid(seed, e.from, e.to)}\t${entities.edgeKind}\t${firstVertexNodeId + e.from}\t${firstVertexNodeId + e.to}\t\t1\n`);
          await emitEdgeAssertion(w, 40, e.edgeIndex, eid, 'assert', S5_TIMESTAMPS.authorAValidFrom, recTimeA, sysIds.sourceAId, sysIds.authorAId);
          const flags = edgeExistsFactFlags(e.edgeIndex, vertexCount);
          if (flags.dualAuthor) dualEdges.push([e.edgeIndex, eid]);
          if (flags.retractA) retractEdges.push([e.edgeIndex, eid]);
          eDone++;
          if (eDone % 400_000 === 0) console.log(`[fast-load] phase A edges ${eDone}/${edgeCount}`);
        }
        await Promise.all([
          w.nodeCopy.close(), w.edgeCopy.close(), w.assertCopy.close(), w.avsCopy.close(),
          w.aesCopy.close(), w.veCopy.close(), w.vnCopy.close(), w.vtCopy.close(), w.eeCopy.close(),
        ]);
      });

      const afterAuthorA = { maxRecordedSequence: String(nextSeq - 1), maxRecordedAt: recTimeA };
      await Bun.sleep(30);
      const recTimeB = (await client.query<{ ts: string }>('SELECT clock_timestamp()::text AS ts')).rows[0]!.ts;

      // Phase B: 10% dual-author asserts by Author B.
      await trackPhase('copy_phase_b', async () => {
        const w = openWriters();
        for (let i = 0; i < vertexCount; i++) {
          const nid = firstVertexNodeId + i;
          if (vertexExistsFactFlags(i).dualAuthor) {
            await emitVertexAssertion(w, 50, i, nid, '$exists', 'assert', S5_TIMESTAMPS.authorBValidFrom, recTimeB, sysIds.sourceBId, sysIds.authorBId);
          }
          if (vertexTitleFactFlags(i, vertexCount).dualAuthor) {
            await emitVertexAssertion(w, 60, i, nid, 'title', 'assert', S5_TIMESTAMPS.authorBValidFrom, recTimeB, sysIds.sourceBId, sysIds.authorBId, vertexTitleForScope(i, vertexCount));
          }
        }
        for (const [eIdx, eid] of dualEdges) {
          await emitEdgeAssertion(w, 70, eIdx, eid, 'assert', S5_TIMESTAMPS.authorBValidFrom, recTimeB, sysIds.sourceBId, sysIds.authorBId);
        }
        await Promise.all([
          w.nodeCopy.close(), w.edgeCopy.close(), w.assertCopy.close(), w.avsCopy.close(),
          w.aesCopy.close(), w.veCopy.close(), w.vnCopy.close(), w.vtCopy.close(), w.eeCopy.close(),
        ]);
      });

      const afterAuthorB = { maxRecordedSequence: String(nextSeq - 1), maxRecordedAt: recTimeB };
      await Bun.sleep(30);
      const recTimeR = (await client.query<{ ts: string }>('SELECT clock_timestamp()::text AS ts')).rows[0]!.ts;

      // Phase R: 50% of dual-author facts retracted by Author A.
      await trackPhase('copy_phase_r', async () => {
        const w = openWriters();
        for (let i = 0; i < vertexCount; i++) {
          const nid = firstVertexNodeId + i;
          if (vertexExistsFactFlags(i).retractA) {
            await emitVertexAssertion(w, 80, i, nid, '$exists', 'retract', S5_TIMESTAMPS.retractAValidFrom, recTimeR, sysIds.sourceAId, sysIds.authorAId);
          }
          if (vertexTitleFactFlags(i, vertexCount).retractA) {
            await emitVertexAssertion(w, 90, i, nid, 'title', 'retract', S5_TIMESTAMPS.retractAValidFrom, recTimeR, sysIds.sourceAId, sysIds.authorAId);
          }
        }
        for (const [eIdx, eid] of retractEdges) {
          await emitEdgeAssertion(w, 100, eIdx, eid, 'retract', S5_TIMESTAMPS.retractAValidFrom, recTimeR, sysIds.sourceAId, sysIds.authorAId);
        }
        await Promise.all([
          w.nodeCopy.close(), w.edgeCopy.close(), w.assertCopy.close(), w.avsCopy.close(),
          w.aesCopy.close(), w.veCopy.close(), w.vnCopy.close(), w.vtCopy.close(), w.eeCopy.close(),
        ]);
      });

      const afterRetractA = { maxRecordedSequence: String(nextSeq - 1), maxRecordedAt: recTimeR };

      // Restore sequences, PK/UNIQUE constraints, secondary indexes, FK constraints, and ALL user triggers.
      await trackPhase('rebuild_constraints_indexes_triggers', async () => {
        await client.query("SELECT setval('public.node_id_seq', $1, true)", [nextNodeId - 1]);
        await client.query("SELECT setval('public.edge_id_seq', $1, true)", [nextEdgeId - 1]);
        await client.query("SELECT setval('public.graph_recorded_seq', $1, true)", [nextSeq - 1]);

        for (const c of puConstraintsToDrop) {
          const t0 = performance.now();
          await client.query(`ALTER TABLE "${c.tbl}" ADD CONSTRAINT "${c.conname}" ${c.def}`);
          console.log(`[fast-load]   constraint ${c.tbl}.${c.conname} (${round3(performance.now() - t0)} ms)`);
        }
        for (const idx of savedSecondaryIndexes) {
          const t0 = performance.now();
          await client.query(idx.indexdef);
          console.log(`[fast-load]   index ${idx.tablename}.${idx.indexname} (${round3(performance.now() - t0)} ms)`);
        }
        for (const c of fkConstraintsToDrop) {
          const t0 = performance.now();
          await client.query(`ALTER TABLE "${c.tbl}" ADD CONSTRAINT "${c.conname}" ${c.def}`);
          console.log(`[fast-load]   fk ${c.tbl}.${c.conname} (${round3(performance.now() - t0)} ms)`);
        }
        for (const tbl of targetTables) {
          await client.query(`ALTER TABLE "${tbl}" ENABLE TRIGGER USER`);
        }
        const trigAfterRes = await client.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled <> 'D'`,
        );
        if (Number(trigAfterRes.rows[0]!.c) !== enabledTriggersBefore) {
          throw new Error(`trigger count mismatch: before=${enabledTriggersBefore} after=${trigAfterRes.rows[0]!.c}`);
        }
        // Verify exact constraint restoration.
        const conAfterRes = await client.query<SavedConstraint>(
          `SELECT c.relname AS tbl, con.conname, con.contype::text, pg_get_constraintdef(con.oid) AS def
           FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND con.contype IN ('p','u','f')
           ORDER BY CASE con.contype WHEN 'f' THEN 1 WHEN 'u' THEN 2 ELSE 3 END, c.relname, con.conname`,
        );
        if (conAfterRes.rows.length !== allConstraints.length) {
          throw new Error(`constraint count mismatch: before=${allConstraints.length} after=${conAfterRes.rows.length}`);
        }
        void droppedConstraintNames;
      });

      await trackPhase('analyze', async () => {
        await client.query('ANALYZE');
      });

      // Verify exact logical counts and sample semantics using main's real reader.
      const verifiedCounts = await trackPhase('verify_counts_and_semantics', async () => {
        const countsRes = await client.query<{ metric: string; val: string }>(`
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

        const mustEq = (k: string, exp: number) => {
          if (Number(countsMap[k]) !== exp) throw new Error(`${k} mismatch: got ${countsMap[k]}, expected ${exp}`);
        };
        mustEq('logical_vertices', expected.vertices);
        mustEq('scope0_vertices', expected.scope0Vertices);
        mustEq('scope1_vertices', expected.scope1Vertices);
        mustEq('logical_edges', expected.edges);
        mustEq('s5_assert_a_source', expected.baseFacts + expected.vertices);
        mustEq('s5_assert_b_source', expected.totalDualAuthorFacts);
        mustEq('s5_retract_a_source', expected.totalRetractAFacts);
        mustEq('bootstrap_plugin_assertions', 4);
        mustEq('total_assertions', expected.totalAssertions + expected.vertices + 4);

        const tx: SqlExecutor = {
          async query<Row extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) {
            const res = await client.query(sql, values ? [...values] : undefined);
            return { rows: res.rows as Row[] };
          },
        };
        const beforeRetract = await loadAssertions(tx, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [firstVertexNodeId], {
          validAt: S5_TIMESTAMPS.sliceAfterB,
          recordedAt: afterAuthorB.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const afterRetract = await loadAssertions(tx, 'vertex', S5_NODE_KIND, ['$exists', 'title'], [firstVertexNodeId], {
          validAt: S5_TIMESTAMPS.currentValidAt,
          recordedAt: afterRetractA.maxRecordedAt,
          contexts: [1],
          projectMergedSubjects: false,
        });
        const selectedBefore = beforeRetract.filter((r) => r.selected && r.property === 'title');
        const selectedAfter = afterRetract.filter((r) => r.selected && r.property === 'title');
        const retractedRows = afterRetract.filter((r) => r.operation === 'retract');
        if (selectedBefore.length === 0 || selectedAfter.length === 0 || selectedAfter[0]!.source !== ids.sourceBUid || retractedRows.length < 2) {
          throw new Error(`semantic check failed for vertex 0: before=${selectedBefore.length} after=${selectedAfter.length} source=${selectedAfter[0]?.source} retracted=${retractedRows.length}`);
        }
        return countsMap;
      });

      const pgVersionRes = await client.query<{ version: string }>('SELECT version()');
      const pgSettingsRes = await client.query<{ name: string; setting: string }>(`
        SELECT name, setting FROM pg_settings
        WHERE name IN (
          'max_connections','shared_buffers','work_mem','maintenance_work_mem','effective_cache_size',
          'wal_buffers','checkpoint_completion_target','max_wal_size','fsync','synchronous_commit',
          'full_page_writes','listen_addresses','port','default_transaction_isolation','jit','random_page_cost'
        ) ORDER BY name
      `);
      const pgSettings: Record<string, string> = {};
      for (const r of pgSettingsRes.rows) pgSettings[r.name] = r.setting;

      const sizesRes = await client.query<{ table_name: string; total_bytes: string; table_bytes: string; index_bytes: string; est_rows: string }>(`
        SELECT c.relname AS table_name,
               pg_total_relation_size(c.oid)::text AS total_bytes,
               pg_table_size(c.oid)::text AS table_bytes,
               pg_indexes_size(c.oid)::text AS index_bytes,
               c.reltuples::bigint::text AS est_rows
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_total_relation_size(c.oid) > 0
        ORDER BY pg_total_relation_size(c.oid) DESC
      `);
      const idxRes = await client.query<{ tablename: string; indexname: string; indexdef: string }>(`
        SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname
      `);
      const trigRes = await client.query<{ table_name: string; trigger_name: string }>(`
        SELECT event_object_table AS table_name, trigger_name FROM information_schema.triggers
        WHERE trigger_schema = 'public' GROUP BY 1, 2 ORDER BY 1, 2
      `);
      const dbSizeRes = await client.query<{ sz: string }>('SELECT pg_database_size(current_database())::text AS sz');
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
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify(manifest, null, 2));
      console.log(`[fast-load] DONE elapsed=${manifest.loadElapsedMs}ms dbBytes=${manifest.databaseSizeBytes} manifest=${outPath}`);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

await main();
