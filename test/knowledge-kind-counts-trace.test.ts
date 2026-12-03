import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { KindCountsCache } from '../src/knowledge/kind-counts-cache.js';
import { parseKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';

// Isolate the status count boundary: store opening and graph reads have their own integration tests.
function product(): { kindCounts(owner: DatabaseOwner, manifest: KindsManifest, seq: number): Promise<{ kind: string; count: number }[]> } {
  return Object.assign(Object.create(KnowledgeProduct.prototype), {
    validAt: () => new Date().toISOString(), kindCountsCache: new KindCountsCache(),
  });
}

test('status count telemetry and shared reads follow the cache revision', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'kind-count-trace-'));
  const run = openTrace({ store: folder, runId: 'kind-counts', console: false });
  const read = spyOn(GraphReader.prototype, 'kindCounts');
  const failure = new Error('count read unavailable');
  try {
    const manifest = parseKinds('{}', '/fixture/madarch/catalog.yaml', '/fixture');
    const subject = product();
    const owner = {} as DatabaseOwner;
    read.mockRejectedValueOnce(failure).mockResolvedValue([{ kind: 'example', count: 3 }]);
    await runInTrace(run, async () => {
      await subject.kindCounts(owner, manifest, 1);
      await subject.kindCounts(owner, manifest, 1);
      await subject.kindCounts(owner, manifest, 1);
    });
    closeTrace(run);
    const spans = readFileSync(run.file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(span => span.name === 'knowledge.kindCounts');
    const attrs = spans.map(span => Object.fromEntries(span.attributes.map((attr: { key: string; value: Record<string, unknown> }) => [attr.key, Object.values(attr.value)[0]])));
    expect(attrs).toHaveLength(3);
    expect(attrs.map(row => row['knowledge.cache.hit'])).toEqual([false, false, true]);
    expect(attrs[0]!['error.message']).toBe(failure.message);
    expect(attrs[0]!['error.stack']).toBe(failure.stack);
    expect(attrs[1]!['knowledge.seq']).toBe('1');
    expect(JSON.parse(attrs[1]!['knowledge.counts'] as string)).toBeArray();
    expect(read).toHaveBeenCalledTimes(2);

    // The same cache must still share an in-flight count and discard it after invalidation.
    const cache = new KindCountsCache();
    let resolve!: (value: { kind: string; count: number }[]) => void;
    let calls = 0;
    const load = () => { calls++; return new Promise<{ kind: string; count: number }[]>(done => { resolve = done; }); };
    const first = cache.counts(1, load);
    const second = cache.counts(1, load);
    expect(calls).toBe(1);
    cache.clear();
    const current = cache.counts(1, async () => [{ kind: 'new', count: 2 }]);
    resolve([{ kind: 'old', count: 1 }]);
    expect(await first).toEqual(await second);
    expect(await current).toEqual([{ kind: 'new', count: 2 }]);
    expect(await cache.counts(1, load)).toEqual([{ kind: 'new', count: 2 }]);
    await expect(cache.counts(2, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    expect(await cache.counts(2, async () => [{ kind: 'retry', count: 3 }])).toEqual([{ kind: 'retry', count: 3 }]);
  } finally {
    read.mockRestore();
    closeTrace(run);
    rmSync(folder, { recursive: true, force: true });
  }
});
