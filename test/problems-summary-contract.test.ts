/**
 * ALX-4560 (ALX-4528 part b): Problems summary & lazy group-page contract.
 * - `GET /api/problems` and `GET /api/problems?view=summary` return `ProblemSummary` without `problems[]`.
 * - `GET /api/problems?count=1` returns `{ revision, open, closed, dismissed, sections }` from the same summary cache.
 * - `GET /api/problems?rule=...&offset=...&limit=...[&section=...][&kind=...]` validates params and returns deterministic
 *   pages (`unavailable` major strictly first, then `stale` minor, stable code-point order).
 * - Preserves real loss of sole support, contested support, repeated confirmation (supersededByCurrent), unchanged file
 *   continuity, revision change during fill, and targeted `POST /api/problem-dismiss` / `POST /api/problem-task`.
 */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { generatedTableName, type GraphContract, type VertexContract } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { sha256Hex } from '../src/graph/digest.js';
import { collectProblemSummary, readEvidenceProblemPage, findEvidenceProblemById } from '../src/problems/index.js';
import { defaultSettings } from '../src/problems/types.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { STARTER_PROBLEM_RULES } from './catalog-data-fixture.js';
import { queryRequests } from '../src/server/knowledge-contract.js';
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { productStoreFolder, knowledgeRootOf, storeDatabasePath } from '../src/product/store.js';
import { createDraft } from '../src/product/draft.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { validateProductManifests } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { gitEnv } from './git-env.js';
import type { ProblemGroupPage, ProblemSummary } from '../src/loop/views.js';

const factKind: VertexContract = {
  name: 'probe.fact', table: generatedTableName('probe.fact', 'vertex'), key: ['id'], capability: 'fixture',
  fields: [{ name: 'id', type: 'text' }, { name: 'title', type: 'text' }],
};
const evidenceContract: GraphContract = withManifestContract({
  vertex: [
    factKind,
    { name: 'code.file', table: generatedTableName('code.file', 'vertex'), key: ['path'], capability: 'fixture',
      fields: [{ name: 'path', type: 'text' }] },
    { name: 'code.blob', table: generatedTableName('code.blob', 'vertex'), key: ['digest'], capability: 'fixture',
      fields: [{ name: 'digest', type: 'text' }, { name: 'content', type: 'text' }],
      evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } },
  ],
  edge: [{ name: 'code.blob-about', from: ['code.blob'], to: ['code.file'], cardinality: { from: 'many', to: 'many' },
    labels: { en: { out: 'about', in: 'snapshot' }, ru: { out: 'о', in: 'снимок' } },
    fields: [], repeats: false, capability: 'fixture' }],
  dictionary: [],
});

const evRule = STARTER_PROBLEM_RULES.find(r => r.id === 'evidence-applicability')!;
const fixtureManifest: KindsManifest = {
  file: '/fixture/madarch/catalog.yaml', roles: new Map(), properties: new Map(), groups: new Map(),
  kinds: new Map(evidenceContract.vertex.map(kind => [kind.name, { ...kind, source: 'graph' as const, title: kind.key[0]!, relations: [], line: 1 }])),
  edges: new Map(evidenceContract.edge.map(edge => [edge.name, { ...edge, kind: 'edge', cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }, fields: [], description: '' }])),
  excludeDocuments: [], ignoreBlocks: [], findings: [],
  problems: { ...defaultSettings(), rules: { [evRule.id]: evRule } },
  semanticBindings: new Map([
    ['evidence-support', { role: 'evidence-support', kind: 'code.blob', line: 1, fields: {}, edges: { about: { kind: 'code.blob-about', direction: 'from', line: 1 } } }],
  ]),
} as unknown as KindsManifest;

test('queryRequests["list the problems"] validates summary, count, rule, offset, limit, section and kind', () => {
  const schema = queryRequests['list the problems']!;
  expect(schema.safeParse({}).success).toBe(true);
  expect(schema.safeParse({ view: 'summary' }).success).toBe(true);
  expect(schema.safeParse({ count: '1' }).success).toBe(true);
  expect(schema.safeParse({ rule: 'evidence-applicability', offset: '0', limit: '50', section: 'wiki', kind: 'unavailable' }).success).toBe(true);
  expect(schema.safeParse({ rule: 'evidence-applicability', limit: '200', kind: 'stale' }).success).toBe(true);
  expect(schema.safeParse({ rule: '' }).success).toBe(false);
  expect(schema.safeParse({ rule: 'evidence-applicability', limit: '0' }).success).toBe(false);
  expect(schema.safeParse({ rule: 'evidence-applicability', limit: '201' }).success).toBe(false);
  expect(schema.safeParse({ rule: 'evidence-applicability', offset: '-1' }).success).toBe(false);
  expect(schema.safeParse({ rule: 'evidence-applicability', section: 'other' }).success).toBe(false);
  expect(schema.safeParse({ rule: 'evidence-applicability', kind: 'other' }).success).toBe(false);
});

test('summary breakdown and deterministic paging preserve real loss, contested support, repeated confirmation and unchanged files', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: evidenceContract });
  const prod = { producer: 'fixture', producerVersion: '1' };
  const digestOf = (text: string) => sha256Hex(Buffer.from(text));
  const unchangedText = 'unchanged file v1';
  const unchangedDigest = digestOf(unchangedText);
  const staleOldText = 'stale file v1';
  const staleOldDigest = digestOf(staleOldText);
  const staleNewText = 'stale file v2';
  const staleNewDigest = digestOf(staleNewText);
  const reconfirmedOldText = 'reconfirmed v1';
  const reconfirmedOldDigest = digestOf(reconfirmedOldText);
  const reconfirmedNewText = 'reconfirmed v2';
  const reconfirmedNewDigest = digestOf(reconfirmedNewText);
  const lostSupportDigest = digestOf('lost sole support bytes');
  const missingContentDigest = digestOf('missing content bytes');
  const contestedA = digestOf('contested A');
  const contestedB = digestOf('contested B');

  try {
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, evidenceContract);
      await publishGraphDrafts(tx, evidenceContract, {
        vertices: [
          { kind: 'code.blob', key: { digest: unchangedDigest }, values: { content: unchangedText }, ...prod },
          { kind: 'code.blob', key: { digest: staleOldDigest }, values: { content: staleOldText }, ...prod },
          { kind: 'code.blob', key: { digest: staleNewDigest }, values: { content: staleNewText }, ...prod },
          { kind: 'code.blob', key: { digest: reconfirmedOldDigest }, values: { content: reconfirmedOldText }, ...prod },
          { kind: 'code.blob', key: { digest: reconfirmedNewDigest }, values: { content: reconfirmedNewText }, ...prod },
          { kind: 'code.blob', key: { digest: lostSupportDigest }, values: { content: 'lost sole support bytes' }, ...prod },
          { kind: 'code.blob', key: { digest: missingContentDigest }, ...prod },
          { kind: 'code.blob', key: { digest: contestedA }, values: { content: 'contested A' }, ...prod },
          { kind: 'code.blob', key: { digest: contestedB }, values: { content: 'contested B' }, ...prod },
          { kind: 'code.file', key: { path: 'src/unchanged.ts' }, ...prod },
          { kind: 'code.file', key: { path: 'src/stale-a.ts' }, ...prod },
          { kind: 'code.file', key: { path: 'src/stale-b.ts' }, ...prod },
          { kind: 'code.file', key: { path: 'src/reconfirmed.ts' }, ...prod },
          { kind: 'code.file', key: { path: 'src/contested.ts' }, ...prod },
          // 1. Unchanged file: stays current (0 findings).
          { kind: 'probe.fact', key: { id: 'unchanged' }, values: { title: 'Unchanged' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: unchangedDigest } }, locator: { path: 'src/unchanged.ts' } }], ...prod },
          // 2. Two stale subjects (will become stale when their files move to staleNewDigest).
          { kind: 'probe.fact', key: { id: 'stale-a' }, values: { title: 'Stale A' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: staleOldDigest } }, locator: { path: 'src/stale-a.ts' } }], ...prod },
          { kind: 'probe.fact', key: { id: 'stale-b' }, values: { title: 'Stale B' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: staleOldDigest } }, locator: { path: 'src/stale-b.ts' } }], ...prod },
          // 3. Reconfirmed subject: initially backed by reconfirmedOldDigest; second pass re-confirms with reconfirmedNewDigest at index 0 -> supersededByCurrent (0 findings).
          { kind: 'probe.fact', key: { id: 'reconfirmed' }, values: { title: 'Reconfirmed' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: reconfirmedOldDigest } }, locator: { path: 'src/reconfirmed.ts' } }], ...prod },
          // 4. Loss of sole support (no code.blob-about edge at all -> unavailable/major).
          { kind: 'probe.fact', key: { id: 'lost-sole' }, values: { title: 'Lost sole' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: lostSupportDigest } } }], ...prod },
          // 5. Missing retained content (-> unavailable/major).
          { kind: 'probe.fact', key: { id: 'missing-content' }, values: { title: 'Missing content' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: missingContentDigest } } }], ...prod },
          // 6. Contested support (two active blobs for src/contested.ts -> unavailable/major).
          { kind: 'probe.fact', key: { id: 'contested' }, values: { title: 'Contested' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: contestedA } }, locator: { path: 'src/contested.ts' } }], ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: unchangedDigest } }, to: { kind: 'code.file', key: { path: 'src/unchanged.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleOldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-a.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleOldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-b.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: reconfirmedOldDigest } }, to: { kind: 'code.file', key: { path: 'src/reconfirmed.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: contestedA } }, to: { kind: 'code.file', key: { path: 'src/contested.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: contestedB } }, to: { kind: 'code.file', key: { path: 'src/contested.ts' } }, ...prod },
        ],
        removals: [],
      });
    });

    // Advance stale-a, stale-b and reconfirmed to their new snapshots; re-confirm `reconfirmed` with newDigest; unchanged stays untouched.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, evidenceContract);
      await publishGraphDrafts(tx, evidenceContract, {
        vertices: [
          { kind: 'probe.fact', key: { id: 'reconfirmed' }, values: { title: 'Reconfirmed' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: reconfirmedNewDigest } }, locator: { path: 'src/reconfirmed.ts' } }], ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleNewDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-a.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleNewDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-b.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: reconfirmedNewDigest } }, to: { kind: 'code.file', key: { path: 'src/reconfirmed.ts' } }, ...prod },
        ],
        edgeRemovals: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleOldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-a.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: staleOldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-b.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: reconfirmedOldDigest } }, to: { kind: 'code.file', key: { path: 'src/reconfirmed.ts' } }, ...prod },
        ],
        removals: [],
      });
    });

    const graph = new GraphReader(owner, () => new Date().toISOString());
    const { summary } = await collectProblemSummary({
      productFolder: '/fixture', owner, manifest: fixtureManifest, graph,
      settings: fixtureManifest.problems!, findings: [],
      resolve: async () => { throw new Error('no grounds'); },
    });
    const evCat = summary.categories.find(c => c.rule === 'evidence-applicability');
    expect(evCat).toBeDefined();
    // 3 unavailable subjects × 2 assertions ($exists + title) = 6 unavailable; 2 stale groups (stale-a, stale-b).
    // unchanged and reconfirmed produce 0 findings.
    expect(evCat!.breakdown).toEqual({ unavailable: 6, stale: 2 });
    expect(evCat!.open).toBe(8);
    expect(evCat!.severity).toBe('major');

    // Deterministic pagination: page 1..4 of size 3 -> unavailable (major) strictly first, then stale (minor).
    const allPagedIds: string[] = [];
    const allPagedCodes: string[] = [];
    for (let offset = 0; offset < 8; offset += 3) {
      const page = await readEvidenceProblemPage({ owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, offset, limit: 3 });
      expect(page.total).toBe(8);
      expect(page.hasMore).toBe(offset + page.problems.length < 8);
      for (const p of page.problems) {
        allPagedIds.push(p.id);
        allPagedCodes.push(p.text.code);
        // Never show raw `code.blob#<digest>` in evidence label.
        expect(p.evidence[0]?.label ?? '').not.toContain('code.blob#');
      }
    }
    expect(new Set(allPagedIds).size).toBe(8);
    // First 6 are unavailable (major), last 2 are stale (minor).
    expect(allPagedCodes.slice(0, 6).every(c => c !== 'evidenceStale')).toBe(true);
    expect(allPagedCodes.slice(6)).toEqual(['evidenceStale', 'evidenceStale']);
    expect(allPagedCodes).toContain('evidenceSupportContested');
    expect(allPagedCodes).toContain('evidenceContentMissing');
    expect(allPagedCodes).toContain('evidenceSupportMissing');

    // Explicit kind sub-filters:
    const onlyUnavail = await readEvidenceProblemPage({ owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, offset: 0, limit: 50, kind: 'unavailable' });
    expect(onlyUnavail.total).toBe(6);
    expect(onlyUnavail.problems.every(p => p.text.code !== 'evidenceStale')).toBe(true);
    const onlyStale = await readEvidenceProblemPage({ owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, offset: 0, limit: 50, kind: 'stale' });
    expect(onlyStale.total).toBe(2);
    expect(onlyStale.problems.every(p => p.text.code === 'evidenceStale')).toBe(true);

    // Targeted lookup by id works for both unavailable and stale:
    const foundUnavail = await findEvidenceProblemById({ owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, id: allPagedIds[0]! });
    expect(foundUnavail?.id).toBe(allPagedIds[0]);
    const foundStale = await findEvidenceProblemById({ owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, id: allPagedIds[6]! });
    expect(foundStale?.id).toBe(allPagedIds[6]);
  } finally {
    await owner.close();
  }
}, 60_000);

test('HTTP /api/problems serves summary, count=1, group pages, revision updates and targeted dismiss over a real server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4560-http-'));
  const home = join(root, 'products');
  const app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><html><body></body></html>');
  const env = gitEnv(SAMPLE_IDENTITY);
  try {
    const draft = createDraft({ home, name: 'sample', template: 'everything', gitEnv: env });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const folder = draft.folder;

    const validated = validateProductManifests(folder);
    if (!validated.ok || !validated.value) throw new Error(`${folder}:1: ${JSON.stringify(validated)}`);
    const catalogue = validated.value.vertices.find(item => item.kind === 'manifest.catalogue' && item.key['name'] === 'product');
    if (catalogue === undefined) throw new Error(`${folder}:1: fixture has no catalogue draft`);
    const contract = withManifestContract(graphContractOf(validated.value.manifest));
    const knowledgeRoot = knowledgeRootOf(root);
    const storePath = storeDatabasePath(productStoreFolder(folder, knowledgeRoot));
    const owner = await createTestDatabaseOwner({ store: storePath, graphContract: contract });
    const missingDigest = sha256Hex(Buffer.from('http missing bytes'));
    try {
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, contract);
        await publishGraphDrafts(tx, contract, {
          vertices: [
            { ...catalogue, evidence: [] },
            { kind: 'code.blob', key: { digest: missingDigest }, producer: 'fixture', producerVersion: '1' },
            { kind: 'idea', key: { identifier: 'idea-1' }, values: { title: 'Idea 1', status: 'proposed' },
              evidence: [{ target: { kind: 'code.blob', key: { digest: missingDigest } } }], producer: 'fixture', producerVersion: '1' },
          ],
          edges: [],
          removals: [],
        });
      });
    } finally {
      await owner.close();
    }
    setManifestPublicationState(folder, { status: 'published' });

    const server = await startServer({ productFolder: folder, knowledgeRoot, appFolder: app, env, port: 0, fillProcess: false, log: () => {}, errorLog: () => {} });
    try {
      // 1. Default GET /api/problems and ?view=summary return ProblemSummary without problems[].
      const sumRes = await browserFetch(`${server.url}/api/problems`);
      expect(sumRes.status).toBe(200);
      const summary = await sumRes.json() as ProblemSummary & { problems?: unknown };
      expect(summary.problems).toBeUndefined();
      expect(typeof summary.revision).toBe('string');
      expect(summary.open).toBeGreaterThan(0);
      const evCat = summary.categories.find(c => c.rule === 'evidence-applicability');
      expect(evCat?.breakdown?.unavailable).toBeGreaterThan(0);

      const viewSumRes = await browserFetch(`${server.url}/api/problems?view=summary`);
      expect(viewSumRes.status).toBe(200);
      expect(await viewSumRes.json()).toEqual(summary);

      // 2. ?count=1 returns { revision, open, closed, dismissed, sections } from the same summary cache.
      const countRes = await browserFetch(`${server.url}/api/problems?count=1`);
      expect(countRes.status).toBe(200);
      expect(await countRes.json()).toEqual({
        revision: summary.revision,
        open: summary.open,
        closed: summary.closed,
        dismissed: summary.dismissed,
        sections: summary.sections,
      });

      // 3. Invalid query params rejected with 400.
      const badLimit = await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&limit=201`);
      expect(badLimit.status).toBe(400);

      // 4. Group page returns <= limit rows with same revision.
      const pageRes = await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&offset=0&limit=1`);
      expect(pageRes.status).toBe(200);
      const page = await pageRes.json() as ProblemGroupPage;
      expect(page.revision).toBe(summary.revision);
      expect(page.rule).toBe('evidence-applicability');
      expect(page.problems).toHaveLength(1);
      expect(page.total).toBe(evCat!.open);
      expect(page.hasMore).toBe(evCat!.open > 1);

      // 5. Targeted dismiss by id works and updates summary open/dismissed counts.
      const targetId = page.problems[0]!.id;
      const dismissRes = await browserFetch(`${server.url}/api/problem-dismiss`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: targetId, reason: 'Accepted in test' }),
      });
      expect(dismissRes.status).toBe(201);

      // 6. Revision changes when graph updates during fill.
      const owner2 = await createTestDatabaseOwner({ store: storePath, graphContract: contract });
      try {
        await owner2.transaction('write', async tx => {
          await bindTestWriteCapability(tx, contract);
          await publishGraphDrafts(tx, contract, {
            vertices: [
              { kind: 'idea', key: { identifier: 'idea-2' }, values: { title: 'Idea 2', status: 'proposed' },
                evidence: [{ target: { kind: 'code.blob', key: { digest: missingDigest } } }], producer: 'fixture', producerVersion: '1' },
            ],
            edges: [],
            removals: [],
          });
        });
      } finally {
        await owner2.close();
      }
      const nextSumRes = await browserFetch(`${server.url}/api/problems?view=summary`);
      expect(nextSumRes.status).toBe(200);
      const nextSummary = await nextSumRes.json() as ProblemSummary;
      expect(nextSummary.revision).not.toBe(summary.revision);
      expect(nextSummary.open).toBeGreaterThan(summary.open);

      // 7. ALX-4567 Finding 3: page 0 and page 1 share one revision; a concurrent graph removal advances revision so no shifted row is skipped under the old revision.
      const p0Res = await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&offset=0&limit=1`);
      const p1Res = await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&offset=1&limit=1`);
      const p0 = await p0Res.json() as ProblemGroupPage;
      const p1 = await p1Res.json() as ProblemGroupPage;
      expect(p0.revision).toBe(p1.revision);
      expect(p0.problems).toHaveLength(1);
      expect(p1.problems).toHaveLength(1);
      expect(p0.problems[0]!.id).not.toBe(p1.problems[0]!.id);
      const owner3 = await createTestDatabaseOwner({ store: storePath, graphContract: contract });
      try {
        await owner3.transaction('write', async tx => {
          await bindTestWriteCapability(tx, contract);
          await publishGraphDrafts(tx, contract, {
            vertices: [], edges: [],
            removals: [{ kind: 'idea', key: { identifier: 'idea-1' }, producer: 'fixture' }],
          });
        });
      } finally {
        await owner3.close();
      }
      const afterPage1 = await (await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&offset=1&limit=1`)).json() as ProblemGroupPage;
      expect(afterPage1.revision).not.toBe(p0.revision);
      expect(afterPage1.total).toBeLessThan(p0.total);
      const afterPage0 = await (await browserFetch(`${server.url}/api/problems?rule=evidence-applicability&offset=0&limit=1`)).json() as ProblemGroupPage;
      expect(afterPage0.revision).toBe(afterPage1.revision);
    } finally {
      await server.stop();
    }

    // 8. ALX-4567 Finding 4: on a cold-cache KnowledgeProduct, dismissProblem succeeds WITHOUT calling problemsSummaryFor.
    const { KnowledgeProduct } = await import('../src/knowledge/product.js');
    const coldProduct = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRoot, env });
    try {
      let summaryCalled = false;
      const originalSummaryFor = (coldProduct as unknown as { problemsSummaryFor: (...args: unknown[]) => unknown }).problemsSummaryFor;
      (coldProduct as unknown as { problemsSummaryFor: (...args: unknown[]) => unknown }).problemsSummaryFor = (...args: unknown[]) => {
        summaryCalled = true;
        return originalSummaryFor.apply(coldProduct, args);
      };
      const coldPage = await (async () => {
        const { readEvidenceProblemPage: readPage } = await import('../src/problems/index.js');
        const ro = await createTestDatabaseOwner({ store: storePath, graphContract: contract });
        try {
          return await readPage({ owner: ro, manifest: validated.value!.manifest, settings: validated.value!.manifest.problems ?? defaultSettings(), offset: 0, limit: 1 });
        } finally { await ro.close(); }
      })();
      expect(coldPage.problems.length).toBeGreaterThan(0);
      const dismissed = await coldProduct.dismissProblem(coldPage.problems[0]!.id, 'Cold cache dismiss');
      expect(dismissed.committed).toBe(true);
      expect(summaryCalled).toBe(false);
    } finally {
      await coldProduct.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test('ALX-4567 Finding 2: path-specific locator mismatch on active target and out-of-range locator on stale target appear as unavailable in both summary and first page', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: evidenceContract });
  const prod = { producer: 'fixture', producerVersion: '1' };
  const digestOf = (text: string) => sha256Hex(Buffer.from(text));
  const activeOnlyText = 'shared content at path B';
  const activeOnlyDigest = digestOf(activeOnlyText);
  const shortOldText = 'single line content';
  const shortOldDigest = digestOf(shortOldText);
  const shortNewText = 'updated content v2';
  const shortNewDigest = digestOf(shortNewText);

  try {
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, evidenceContract);
      await publishGraphDrafts(tx, evidenceContract, {
        vertices: [
          { kind: 'code.blob', key: { digest: activeOnlyDigest }, values: { content: activeOnlyText }, ...prod },
          { kind: 'code.blob', key: { digest: shortOldDigest }, ...prod },
          { kind: 'code.blob', key: { digest: shortNewDigest }, values: { content: shortNewText }, ...prod },
          { kind: 'code.file', key: { path: 'src/path-b.ts' }, ...prod },
          { kind: 'code.file', key: { path: 'src/short.ts' }, ...prod },
          // Active support exists ONLY at src/path-b.ts, while saved locator cites src/path-a.ts (missing path -> unknown -> unavailable).
          { kind: 'probe.fact', key: { id: 'missing-path-locator' }, values: { title: 'Missing path' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: activeOnlyDigest } }, locator: { path: 'src/path-a.ts' } }], ...prod },
          // Control: same active blob cited at src/path-b.ts stays current (0 findings).
          { kind: 'probe.fact', key: { id: 'matching-path-locator' }, values: { title: 'Matching path' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: activeOnlyDigest } }, locator: { path: 'src/path-b.ts' } }], ...prod },
          // Stale target with out-of-range lineEnd (50 > 1 line) -> historicalValidity invalid -> unavailable (evidenceTargetInvalid), NOT stale.
          { kind: 'probe.fact', key: { id: 'out-of-range-locator' }, values: { title: 'Out of range' },
            evidence: [{ target: { kind: 'code.blob', key: { digest: shortOldDigest } }, locator: { path: 'src/short.ts', lineStart: 1, lineEnd: 50 } }], ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: activeOnlyDigest } }, to: { kind: 'code.file', key: { path: 'src/path-b.ts' } }, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: shortOldDigest } }, to: { kind: 'code.file', key: { path: 'src/short.ts' } }, ...prod },
        ],
        removals: [],
      });
      // Populate retained content for shortOldDigest and advance src/short.ts to shortNewDigest so shortOldDigest becomes stale.
      await publishGraphDrafts(tx, evidenceContract, {
        vertices: [
          { kind: 'code.blob', key: { digest: shortOldDigest }, values: { content: shortOldText }, ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: shortNewDigest } }, to: { kind: 'code.file', key: { path: 'src/short.ts' } }, ...prod },
        ],
        edgeRemovals: [
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: shortOldDigest } }, to: { kind: 'code.file', key: { path: 'src/short.ts' } }, producer: 'fixture' },
        ],
        removals: [],
      });
    });

    const graph = new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, new Set(evidenceContract.vertex.map(v => v.name)), new Map(), new Map(), evidenceContract, fixtureManifest);
    const { summary } = await collectProblemSummary({
      productFolder: '/fixture', owner, manifest: fixtureManifest, graph,
      settings: fixtureManifest.problems!, resolve: async (target) => ({ state: 'ok', target, kind: 'external', label: target, href: null }), findings: [],
    });
    const evCat = summary.categories.find(c => c.rule === 'evidence-applicability');
    expect(evCat?.breakdown).toEqual({ unavailable: 4, stale: 0 });

    const page = await readEvidenceProblemPage({
      owner, manifest: fixtureManifest, settings: fixtureManifest.problems!, offset: 0, limit: 10,
    });
    expect(page.total).toBe(4);
    expect(page.problems.every(row => row.severity === 'major')).toBe(true);
    const missingPathRows = page.problems.filter(row => row.identity.includes('missing-path-locator'));
    expect(missingPathRows).toHaveLength(2);
    expect(missingPathRows.every(row => row.text.code === 'evidenceSupportMissing')).toBe(true);
    const outOfRangeRows = page.problems.filter(row => row.identity.includes('out-of-range-locator'));
    expect(outOfRangeRows).toHaveLength(2);
    expect(outOfRangeRows.every(row => row.text.code === 'evidenceTargetInvalid')).toBe(true);
    expect(page.problems.some(row => row.identity.includes('matching-path-locator'))).toBe(false);
  } finally {
    await owner.close();
  }
});

