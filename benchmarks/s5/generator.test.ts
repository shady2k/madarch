import { describe, expect, test } from 'bun:test';
import { S5_SEED } from './config.js';
import {
  buildWorkload,
  computeDatasetDigest,
  computeLayout,
  edgeExistsFactFlags,
  expectedDatasetCounts,
  generateEdges,
  scopeOfVertex,
  vertexExistsFactFlags,
  vertexTitleFactFlags,
} from './generator.js';

describe('S5 deterministic generator', () => {
  const smallConfig = { seed: S5_SEED, vertexCount: 2_000, edgeCount: 4_000 };

  test('is deterministic for the same seed and differs for another seed', () => {
    const first = computeDatasetDigest(smallConfig);
    const second = computeDatasetDigest(smallConfig);
    const other = computeDatasetDigest({ ...smallConfig, seed: S5_SEED + 1 });
    expect(first.sha256).toBe(second.sha256);
    expect(first.edgeCount).toBe(4_000);
    expect(other.sha256).not.toBe(first.sha256);
  });

  test('produces exact unique directed edges with no self-loops and dense degrees', () => {
    const seen = new Set<string>();
    const outDegree = new Int32Array(smallConfig.vertexCount);
    let crossScope = 0;
    for (const edge of generateEdges(smallConfig)) {
      expect(edge.from).not.toBe(edge.to);
      const key = `${edge.from}:${edge.to}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      outDegree[edge.from]!++;
      if (scopeOfVertex(edge.from, smallConfig.vertexCount) !== scopeOfVertex(edge.to, smallConfig.vertexCount)) {
        crossScope++;
      }
    }
    expect(seen.size).toBe(smallConfig.edgeCount);
    expect(crossScope).toBeGreaterThan(0);

    const layout = computeLayout(smallConfig);
    expect(outDegree[0]!).toBeGreaterThanOrEqual(layout.superHubExtraDegree);
    expect(outDegree[layout.superHubsPerScope]!).toBeGreaterThanOrEqual(layout.denseTargetDegree);
  });

  test('satisfies exact 10% dual-author and 5% retraction ratios on full 960k/1.92M scale', () => {
    const counts = expectedDatasetCounts();
    expect(counts.vertices).toBe(960_000);
    expect(counts.edges).toBe(1_920_000);
    expect(counts.scope0Vertices).toBe(480_000);
    expect(counts.scope1Vertices).toBe(480_000);
    expect(counts.baseFacts).toBe(3_840_000);
    expect(counts.totalDualAuthorFacts).toBe(384_000);
    expect(counts.totalRetractAFacts).toBe(192_000);
    expect(counts.totalDualAuthorFacts / counts.baseFacts).toBe(0.1);
    expect(counts.totalRetractAFacts / counts.totalDualAuthorFacts).toBe(0.5);
    expect(counts.totalAssertions).toBe(4_416_000);

    expect(vertexExistsFactFlags(0)).toEqual({ dualAuthor: true, retractA: true });
    expect(vertexExistsFactFlags(10)).toEqual({ dualAuthor: true, retractA: false });
    expect(vertexTitleFactFlags(0, 960_000)).toEqual({ dualAuthor: true, retractA: true });
    expect(edgeExistsFactFlags(0, 960_000)).toEqual({ dualAuthor: true, retractA: true });
  });

  test('workload write targets are disjoint from dense read targets', () => {
    const workload = buildWorkload(smallConfig);
    const readSet = new Set([...workload.neighborsPageVertices, ...workload.twoHopStartVertices]);
    for (const w of workload.writeTargetVertices) {
      expect(readSet.has(w)).toBe(false);
    }
  });
});
