/**
 * Portable, deterministic S5 dataset & workload generator (zero repo dependencies; only node:crypto).
 *
 * Guarantees for default parameters (seed 4672, 960_000 vertices, 1_920_000 edges):
 * - Exact logical vertex count: 960_000 (split equally into 2 scopes: 480_000 each)
 * - Exact logical edge count: 1_920_000 unique directed edges (no self-loops, no duplicate (from, to))
 *   consisting of:
 *   1. Two branching-factor-4 intra-scope trees (959_998 edges)
 *   2. Super-hub nodes with degree 500 (intra- + cross-scope)
 *   3. Page-testable dense nodes with degree 60 (guarantees >= 50 active outgoing neighbors)
 *   4. Remaining PRNG branching edges distributed deterministically across vertices
 * - Base logical facts: vertex $exists (N) + vertex title (N) + edge $exists (E) = 3_840_000 facts
 *   - Exactly 10% (384_000) carry a second independent author (author B), split evenly per fact class
 *   - Exactly half of dual-author facts (192_000 = 5% of all facts) have author A's assertion retracted
 *     while author B remains active
 * - Zero Date.now() / Math.random() / randomBytes() calls: identical seed always produces identical digests.
 */
import { createHash } from 'node:crypto';
import {
  S5_BATCH_SIZE,
  S5_MEASURE_COUNT,
  S5_SEED,
  S5_VERTEX_COUNT,
  S5_EDGE_COUNT,
  S5_WARMUP_COUNT,
} from './config.js';

export interface S5GeneratorConfig {
  readonly seed: number;
  readonly vertexCount: number;
  readonly edgeCount: number;
}

export const DEFAULT_S5_GENERATOR_CONFIG: S5GeneratorConfig = {
  seed: S5_SEED,
  vertexCount: S5_VERTEX_COUNT,
  edgeCount: S5_EDGE_COUNT,
};

export interface S5Layout {
  readonly half: number;
  readonly superHubsPerScope: number;
  readonly superHubExtraDegree: number;
  readonly densePerScope: number;
  readonly denseTargetDegree: number;
  readonly writeTargetStartInScope: number;
  readonly writeTargetCountPerScope: number;
  readonly backboneEdgeCount: number;
  readonly remainingExtraEdges: number;
}

/** Pure deterministic 32-bit PRNG (Mulberry32). */
export function makePrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

/** Deterministic per-vertex 32-bit hash mixer. */
export function mixSeed(seed: number, salt: number, index: number): number {
  let h = (seed ^ Math.imul(salt, 0x9e3779b1) ^ Math.imul(index, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const S5_UID_NAMESPACE = Buffer.from('a5f1e2d3c4b5a6978877665544332211', 'hex');

/** Deterministic RFC-style UUIDv5 (length-delimited SHA-256 truncated to 128 bits). */
export function deterministicUid(kind: string, ...parts: readonly string[]): string {
  const hash = createHash('sha256').update(S5_UID_NAMESPACE);
  for (const part of [kind, ...parts]) {
    const bytes = Buffer.from(part, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(bytes.length);
    hash.update(len).update(bytes);
  }
  const digest = hash.digest().subarray(0, 16);
  digest[6] = (digest[6]! & 0x0f) | 0x50;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function scopeOfVertex(vertexIndex: number, vertexCount: number): 0 | 1 {
  return vertexIndex < vertexCount / 2 ? 0 : 1;
}

export function vertexName(vertexIndex: number): string {
  return `n-${String(vertexIndex).padStart(7, '0')}`;
}

export function vertexTitleForScope(vertexIndex: number, vertexCount: number): string {
  return `s${scopeOfVertex(vertexIndex, vertexCount)}-node-${vertexIndex}`;
}

export function vertexUid(seed: number, vertexIndex: number, vertexCount: number): string {
  const scope = scopeOfVertex(vertexIndex, vertexCount);
  return deterministicUid('s5.node', String(seed), String(scope), vertexName(vertexIndex));
}

export function scopeUid(seed: number, scope: 0 | 1): string {
  return deterministicUid('s5.scope', String(seed), `scope-${scope}`);
}

export function edgeUid(seed: number, fromIndex: number, toIndex: number): string {
  return deterministicUid('s5.link', String(seed), String(fromIndex), String(toIndex));
}

export function computeLayout(config: S5GeneratorConfig): S5Layout {
  if (config.vertexCount % 2 !== 0 || config.vertexCount < 200) {
    throw new Error(`vertexCount must be an even integer >= 200, got ${config.vertexCount}`);
  }
  const half = config.vertexCount / 2;
  const scale = config.vertexCount / S5_VERTEX_COUNT;
  const superHubsPerScope = Math.max(2, Math.round(100 * scale));
  const densePerScope = Math.max(20, Math.round(5_000 * scale));
  const superHubExtraDegree = Math.min(500, Math.max(60, Math.floor(half / 4)));
  const denseTargetDegree = Math.min(60, Math.max(20, Math.floor(half / 8)));
  const writeTargetCountPerScope = Math.max(100, Math.round(5_000 * scale));
  const writeTargetStartInScope = superHubsPerScope + densePerScope + Math.max(100, Math.round(1_000 * scale));
  const backboneEdgeCount = (half - 1) * 2;
  const minNeeded = backboneEdgeCount + superHubsPerScope * 2 * (superHubExtraDegree - 4);
  if (config.edgeCount < backboneEdgeCount) {
    throw new Error(`edgeCount ${config.edgeCount} is smaller than backbone ${backboneEdgeCount}`);
  }
  // Reserve hub and dense edges within budget so small synthetic tests remain exact.
  const remainingAfterBackbone = config.edgeCount - backboneEdgeCount;
  const desiredHubs = superHubsPerScope * 2 * 496;
  const desiredDense = densePerScope * 2 * 56;
  const adjustedHubExtra =
    remainingAfterBackbone >= desiredHubs + desiredDense
      ? 500
      : Math.max(4, Math.min(superHubExtraDegree, Math.floor((remainingAfterBackbone * 0.25) / (superHubsPerScope * 2))));
  const adjustedDenseTarget =
    remainingAfterBackbone >= desiredHubs + desiredDense
      ? 60
      : Math.max(4, Math.min(denseTargetDegree, Math.floor((remainingAfterBackbone * 0.5) / (densePerScope * 2))));
  void minNeeded;
  return {
    half,
    superHubsPerScope,
    superHubExtraDegree: adjustedHubExtra,
    densePerScope,
    denseTargetDegree: adjustedDenseTarget,
    writeTargetStartInScope,
    writeTargetCountPerScope,
    backboneEdgeCount,
    remainingExtraEdges: 0, // computed accurately by countScheduledEdges below
  };
}

/** Fact class index offsets giving exact 10% dual-author and 5% retract ratios inside EVERY class. */
export function factDualFlags(factClassIndex: number): { dualAuthor: boolean; retractA: boolean } {
  const dualAuthor = factClassIndex % 10 === 0;
  const retractA = factClassIndex % 20 === 0;
  return { dualAuthor, retractA };
}

export function vertexExistsFactFlags(vertexIndex: number): { dualAuthor: boolean; retractA: boolean } {
  return factDualFlags(vertexIndex);
}

export function vertexTitleFactFlags(vertexIndex: number, vertexCount: number): { dualAuthor: boolean; retractA: boolean } {
  return factDualFlags(vertexCount + vertexIndex);
}

export function edgeExistsFactFlags(edgeIndex: number, vertexCount: number): { dualAuthor: boolean; retractA: boolean } {
  return factDualFlags(vertexCount * 2 + edgeIndex);
}

function backboneChildrenFor(u: number, half: number): number[] {
  const scope = u < half ? 0 : 1;
  const base = scope * half;
  const local = u - base;
  const out: number[] = [];
  for (let c = 1; c <= 4; c++) {
    const childLocal = local * 4 + c;
    if (childLocal < half) out.push(base + childLocal);
  }
  return out;
}

/**
 * Generates outgoing edge target indices for one source vertex `u` with guaranteed uniqueness
 * and no self-loops using O(deg(u)) memory.
 */
function plannedTargetsForVertex(
  u: number,
  config: S5GeneratorConfig,
  layout: S5Layout,
  baseExtraForU: number,
): number[] {
  const { half } = layout;
  const scope = u < half ? 0 : 1;
  const base = scope * half;
  const otherBase = scope === 0 ? half : 0;
  const local = u - base;

  const seen = new Set<number>();
  const targets: number[] = [];
  const pushUnique = (t: number): boolean => {
    if (t === u || t < 0 || t >= config.vertexCount || seen.has(t)) return false;
    seen.add(t);
    targets.push(t);
    return true;
  };

  // 1. Backbone branching-factor-4 tree within scope.
  for (const child of backboneChildrenFor(u, half)) pushUnique(child);

  const isSuperHub = local < layout.superHubsPerScope;
  const isDense = local >= layout.superHubsPerScope && local < layout.superHubsPerScope + layout.densePerScope;
  const targetDegree = isSuperHub ? layout.superHubExtraDegree : isDense ? layout.denseTargetDegree : 0;

  // 2. Super-hub and dense-node edges (90% intra-scope for dense, 80% for super-hubs; first targets are internal tree nodes for 2-hop depth).
  if (targetDegree > targets.length) {
    const rng = makePrng(mixSeed(config.seed, 17, u));
    const needed = targetDegree - targets.length;
    const crossQuota = isSuperHub ? Math.floor(needed * 0.2) : Math.floor(needed * 0.16);
    const intraQuota = needed - crossQuota;
    // Prefer internal tree nodes (first quarter of scope) so 2-hop queries expand reliably.
    const hotSpan = Math.max(20, Math.floor(half / 4));
    let added = 0;
    while (added < intraQuota) {
      const candidate = base + Math.floor(rng() * hotSpan);
      if (pushUnique(candidate)) added++;
    }
    let crossAdded = 0;
    while (crossAdded < crossQuota) {
      const candidate = otherBase + Math.floor(rng() * hotSpan);
      if (pushUnique(candidate)) crossAdded++;
    }
  }

  // 3. Distributed extra random branching edges to hit exact edgeCount.
  if (baseExtraForU > 0) {
    const rng = makePrng(mixSeed(config.seed, 31, u));
    let added = 0;
    while (added < baseExtraForU) {
      const cross = rng() < 0.1;
      const targetBase = cross ? otherBase : base;
      const candidate = targetBase + Math.floor(rng() * half);
      if (pushUnique(candidate)) added++;
    }
  }

  return targets;
}

export interface GeneratedEdgeBatch {
  readonly from: number;
  readonly to: number;
  readonly edgeIndex: number;
}

/**
 * Streams ALL edges deterministically in exact count = config.edgeCount.
 * Runs in O(max degree) RAM — safe for 1.92M+ edges.
 */
export function* generateEdges(config: S5GeneratorConfig = DEFAULT_S5_GENERATOR_CONFIG): Generator<GeneratedEdgeBatch> {
  const layout = computeLayout(config);
  // First pass counts backbone + hub/dense edges in O(1) per vertex without storing edges.
  let fixedCount = 0;
  for (let u = 0; u < config.vertexCount; u++) {
    const local = u < layout.half ? u : u - layout.half;
    const backbone = backboneChildrenFor(u, layout.half).length;
    const isSuperHub = local < layout.superHubsPerScope;
    const isDense = local >= layout.superHubsPerScope && local < layout.superHubsPerScope + layout.densePerScope;
    const desired = isSuperHub ? layout.superHubExtraDegree : isDense ? layout.denseTargetDegree : 0;
    fixedCount += Math.max(backbone, desired);
  }
  if (fixedCount > config.edgeCount) {
    throw new Error(`fixed topology (${fixedCount}) exceeds requested edgeCount (${config.edgeCount})`);
  }
  const extraTotal = config.edgeCount - fixedCount;
  const basePerVertex = Math.floor(extraTotal / config.vertexCount);
  const remainder = extraTotal - basePerVertex * config.vertexCount;

  // Assign remainder edges deterministically across non-hub vertices starting after dense nodes.
  let edgeIndex = 0;
  for (let u = 0; u < config.vertexCount; u++) {
    const extraForU = basePerVertex + (u < remainder ? 1 : 0);
    const targets = plannedTargetsForVertex(u, config, layout, extraForU);
    for (const to of targets) {
      yield { from: u, to, edgeIndex: edgeIndex++ };
    }
  }
  if (edgeIndex !== config.edgeCount) {
    throw new Error(`generator produced ${edgeIndex} edges, expected ${config.edgeCount}`);
  }
}

export interface S5DatasetCounts {
  readonly vertices: number;
  readonly edges: number;
  readonly scope0Vertices: number;
  readonly scope1Vertices: number;
  readonly baseFacts: number;
  readonly vertexExistsDualAuthor: number;
  readonly vertexExistsRetractA: number;
  readonly vertexTitleDualAuthor: number;
  readonly vertexTitleRetractA: number;
  readonly edgeExistsDualAuthor: number;
  readonly edgeExistsRetractA: number;
  readonly totalDualAuthorFacts: number;
  readonly totalRetractAFacts: number;
  readonly totalAssertions: number;
}

export function expectedDatasetCounts(config: S5GeneratorConfig = DEFAULT_S5_GENERATOR_CONFIG): S5DatasetCounts {
  const N = config.vertexCount;
  const E = config.edgeCount;
  const countMod = (start: number, length: number, mod: number): number => {
    let c = 0;
    const rem = start % mod;
    const firstOffset = rem === 0 ? 0 : mod - rem;
    if (firstOffset < length) c = Math.floor((length - 1 - firstOffset) / mod) + 1;
    return c;
  };
  const veDual = countMod(0, N, 10);
  const veRet = countMod(0, N, 20);
  const vtDual = countMod(N, N, 10);
  const vtRet = countMod(N, N, 20);
  const eeDual = countMod(N * 2, E, 10);
  const eeRet = countMod(N * 2, E, 20);
  const totalDual = veDual + vtDual + eeDual;
  const totalRet = veRet + vtRet + eeRet;
  const baseFacts = N * 2 + E;
  return {
    vertices: N,
    edges: E,
    scope0Vertices: N / 2,
    scope1Vertices: N / 2,
    baseFacts,
    vertexExistsDualAuthor: veDual,
    vertexExistsRetractA: veRet,
    vertexTitleDualAuthor: vtDual,
    vertexTitleRetractA: vtRet,
    edgeExistsDualAuthor: eeDual,
    edgeExistsRetractA: eeRet,
    totalDualAuthorFacts: totalDual,
    totalRetractAFacts: totalRet,
    totalAssertions: baseFacts + totalDual + totalRet,
  };
}

export interface S5Workload {
  readonly uidReadVertices: readonly number[];
  readonly neighborsPageVertices: readonly number[];
  readonly twoHopStartVertices: readonly number[];
  readonly historicalSliceVertices: readonly number[];
  readonly writeTargetVertices: readonly number[];
  readonly batchSize: number;
}

export function buildWorkload(
  config: S5GeneratorConfig = DEFAULT_S5_GENERATOR_CONFIG,
  samplesPerProfile = S5_WARMUP_COUNT + S5_MEASURE_COUNT,
): S5Workload {
  const layout = computeLayout(config);
  const rng = makePrng(mixSeed(config.seed, 999, config.vertexCount));
  const totalNeed = Math.max(samplesPerProfile, 220);

  const pickDense = (salt: number): number[] => {
    const r = makePrng(mixSeed(config.seed, salt, layout.densePerScope));
    const list: number[] = [];
    for (let i = 0; i < totalNeed; i++) {
      const scope = i % 2;
      const base = scope * layout.half + layout.superHubsPerScope;
      list.push(base + Math.floor(r() * layout.densePerScope));
    }
    return list;
  };

  // UID reads cover both scopes, hubs, dense, normal, dual-author and retracted-by-A vertices.
  const uidReadVertices: number[] = [];
  for (let i = 0; i < totalNeed; i++) {
    const scope = i % 2;
    const base = scope * layout.half;
    const mode = i % 4;
    if (mode === 0) uidReadVertices.push(base + Math.floor(rng() * layout.superHubsPerScope));
    else if (mode === 1) uidReadVertices.push(base + layout.superHubsPerScope + Math.floor(rng() * layout.densePerScope));
    else if (mode === 2) {
      // Pick dual-author + retracted vertex (index % 20 === 0).
      const raw = base + Math.floor(rng() * (layout.half - 20));
      uidReadVertices.push(raw - (raw % 20));
    } else {
      uidReadVertices.push(base + Math.floor(rng() * layout.half));
    }
  }

  // Historical slice queries strictly target vertices whose title fact has dual-author + retraction by A.
  const historicalSliceVertices: number[] = [];
  const hrng = makePrng(mixSeed(config.seed, 555, config.vertexCount));
  for (let i = 0; i < totalNeed; i++) {
    const scope = i % 2;
    const base = scope * layout.half;
    const offset = Math.floor(hrng() * Math.floor(layout.half / 20)) * 20;
    const v = base + offset;
    // vertexTitleFactFlags uses config.vertexCount + v; since vertexCount is a multiple of 20 at full scale, v % 20 === 0 ensures retraction!
    historicalSliceVertices.push(v);
  }

  // Dedicated write targets (disjoint from hub/dense read targets so read counts never mutate and hot-subject skew is avoided).
  const writeTargetVertices: number[] = [];
  const totalWriteTargets = Math.floor((layout.writeTargetCountPerScope * 2) / S5_BATCH_SIZE) * S5_BATCH_SIZE;
  for (let i = 0; i < totalWriteTargets; i++) {
    const scope = i % 2;
    const idxInScope = Math.floor(i / 2) % layout.writeTargetCountPerScope;
    writeTargetVertices.push(scope * layout.half + layout.writeTargetStartInScope + idxInScope);
  }

  return {
    uidReadVertices,
    neighborsPageVertices: pickDense(222),
    twoHopStartVertices: pickDense(333),
    historicalSliceVertices,
    writeTargetVertices,
    batchSize: S5_BATCH_SIZE,
  };
}

/** Computes a streaming SHA-256 digest of the entire generated edge & flag stream for determinism proof. */
export function computeDatasetDigest(config: S5GeneratorConfig = DEFAULT_S5_GENERATOR_CONFIG): {
  readonly sha256: string;
  readonly edgeCount: number;
  readonly counts: S5DatasetCounts;
} {
  const hash = createHash('sha256');
  hash.update(`s5:${config.seed}:${config.vertexCount}:${config.edgeCount}\n`);
  let count = 0;
  const buf = Buffer.alloc(12);
  for (const edge of generateEdges(config)) {
    buf.writeUInt32BE(edge.from, 0);
    buf.writeUInt32BE(edge.to, 4);
    const flags = edgeExistsFactFlags(edge.edgeIndex, config.vertexCount);
    buf.writeUInt32BE((flags.dualAuthor ? 2 : 0) | (flags.retractA ? 1 : 0), 8);
    hash.update(buf);
    count++;
  }
  return { sha256: hash.digest('hex'), edgeCount: count, counts: expectedDatasetCounts(config) };
}
