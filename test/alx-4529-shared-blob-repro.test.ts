import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDatabaseOwner } from './test-database.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { gitEnv } from './git-env.js';
import { extract as diskExtract } from '../plugins/disk/main.js';
import diskContract from '../plugins/disk/contract.json';
import { extract as glossaryExtract } from '../plugins/glossary/main.js';
import { extract as quarantineExtract } from '../plugins/test-quarantine/main.js';
import { reconcileFacts, type ExtractContext, type OwnFacts, type Unit, type UnitResult } from '../src/plugin-sdk.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { prepareGraphSchema } from '../src/adapters/schemas/graph.js';
import { SCHEMA_REVISION } from '../src/adapters/schemas/graph-definition.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { readKindAssertions, vanishedCurrentEvidence } from '../src/graph/records.js';
import { readEvidenceStates } from '../src/graph/evidence-read.js';
import { unsupportedEvidenceTargets } from '../src/graph/producer-facts.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { collectProblems } from '../src/problems/index.js';
import enLocale from '../wiki/app/src/locales/en.json';
import ruLocale from '../wiki/app/src/locales/ru.json';
import { catalogueRequests, parseRequest } from '../src/graph/door-contract.js';
import { createAgentSubmission } from '../src/fill/agent-submit.js';
import { attemptPaths } from '../src/fill/attempt-paths.js';
import { createGitSnapshotSource, type RepositoryPin } from '../src/plugin/repository-snapshot.js';
import { sha256Hex } from '../src/graph/digest.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { defaultSettings } from '../src/problems/types.js';
import { STARTER_PROBLEM_RULES } from './catalog-data-fixture.js';
import { wireEvidence } from '../src/graph/graph-writes.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim();
}

function initRepo(dir: string, files: Record<string, string>, msg: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const env = gitEnv(SAMPLE_IDENTITY);
  for (const [rel, body] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  execFileSync('git', ['-C', dir, 'add', '-A'], { env });
  execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env });
  return git(dir, 'rev-parse', 'HEAD');
}

function commitRepo(dir: string, files: Record<string, string>, msg: string): string {
  const env = gitEnv(SAMPLE_IDENTITY);
  for (const [rel, body] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  execFileSync('git', ['-C', dir, 'add', '-A'], { env });
  execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env });
  return git(dir, 'rev-parse', 'HEAD');
}

function removeFromRepo(dir: string, rel: string, msg: string): string {
  const env = gitEnv(SAMPLE_IDENTITY);
  rmSync(join(dir, rel));
  execFileSync('git', ['-C', dir, 'add', '-A'], { env });
  execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env });
  return git(dir, 'rev-parse', 'HEAD');
}

const graphContract: GraphContract = withManifestContract({
  evidenceSupport: { kind: 'code.blob', edgeKind: 'code.blob-about', direction: 'from' },
  vertex: [
    { name: 'code.repository', table: generatedTableName('code.repository', 'vertex'), key: ['name'], capability: 'fixture', fields: [{ name: 'name', type: 'text' }] },
    {
      name: 'code.file',
      table: generatedTableName('code.file', 'vertex'),
      key: ['path'],
      keyEdges: [{ role: 'code.file-repository', edge: 'code.file-repository', direction: 'from', onDelete: 'restrict' }],
      capability: 'fixture',
      fields: [
        { name: 'path', type: 'text' },
        { name: 'blob', type: 'text', nullable: true },
        { name: 'mode', type: 'text', nullable: true },
        { name: 'form', type: 'text', nullable: true },
        { name: 'bytes', type: 'bigint', nullable: true },
        { name: 'lines', type: 'bigint', nullable: true },
        { name: 'language', type: 'text', nullable: true },
        { name: 'languages', type: 'json', nullable: true, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } },
        { name: 'class', type: 'text', nullable: true },
      ],
    },
    {
      name: 'code.blob',
      table: generatedTableName('code.blob', 'vertex'),
      key: ['digest'],
      capability: 'fixture',
      fields: [{ name: 'digest', type: 'text' }, { name: 'content', type: 'text' }],
      evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' },
    },
    { name: 'idea', table: generatedTableName('idea', 'vertex'), key: ['identifier'], capability: 'fixture', fields: [{ name: 'identifier', type: 'text' }, { name: 'title', type: 'text' }] },
  ],
  edge: [
    { name: 'code.blob-about', from: ['code.blob'], to: ['code.file', 'code.repository'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'about', in: 'snapshot' }, ru: { out: 'о', in: 'снимок' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.contains', from: ['code.repository'], to: ['code.file'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'contains', in: 'in' }, ru: { out: 'содержит', in: 'в' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'in', in: 'has' }, ru: { out: 'в', in: 'файл' } }, fields: [], repeats: false, capability: 'fixture' },
  ],
  dictionary: [],
});

const evRule = STARTER_PROBLEM_RULES.find(r => r.id === 'evidence-applicability')!;
const manifest: KindsManifest = {
  file: '/fixture/madarch/catalog.yaml', roles: new Map(), properties: new Map(), groups: new Map(), findings: [],
  excludeDocuments: [], ignoreBlocks: [],
  problems: { ...defaultSettings(), rules: { [evRule.id]: evRule } },
  kinds: new Map(graphContract.vertex.map(kind => [kind.name, { ...kind, source: 'graph' as const, title: kind.key[0]!, relations: [], line: 1 }])),
  edges: new Map(graphContract.edge.map(edge => [edge.name, { ...edge, kind: 'edge', cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }, fields: [], description: '' }])),
  semanticBindings: new Map([
    ['repository', { role: 'repository', kind: 'code.repository', fields: { name: 'name' }, line: 1 }],
    ['file', { role: 'file', kind: 'code.file', fields: { path: 'path', blob: 'blob', mode: 'mode', form: 'form', bytes: 'bytes' }, edges: { repository: { kind: 'code.file-repository', direction: 'from' } }, line: 1 }],
    ['evidence-support', { role: 'evidence-support', kind: 'code.blob', fields: {}, edges: { about: { kind: 'code.blob-about', direction: 'from' } }, line: 1 }],
  ]),
} as unknown as KindsManifest;

const repoRef = (name: string) => ({ kind: 'code.repository', key: { name } });
const fileRef = (repo: string, path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repoRef(repo) } });
const blobRef = (digest: string) => ({ kind: 'code.blob', key: { digest } });

test('Option C P1: bound support isolates A and B across shared README.md, disk partial fill, deletions, and unsupported targets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4529-p1-'));
  const repoA = join(root, 'A');
  const repoB = join(root, 'B');
  const sharedReadme = '# Shared Product README\nCommon line\n';
  const deletedDoc = '# Temporary Doc\nWill be deleted\n';
  const sharedDigest = sha256Hex(Buffer.from(sharedReadme));
  const deletedDigest = sha256Hex(Buffer.from(deletedDoc));
  const cA1 = initRepo(repoA, { 'README.md': sharedReadme, 'other.ts': 'export const o = 1;\n', 'TEMP.md': deletedDoc }, 'A c1');
  const cB1 = initRepo(repoB, { 'README.md': sharedReadme }, 'B c1');

  const unused = async (): Promise<never> => { throw new Error('unexpected host call'); };
  const dummyCtx = { signal: new AbortController().signal, progress: () => {}, heartbeat: () => {}, facts: { apply: unused }, reconcile: unused, agent: unused, read: unused, graph: { ownFacts: unused, files: unused, value: unused, removedEnds: unused, unevidenced: unused } };
  const edgeOutputs = [
    { kind: 'code.blob-about', from: 'code.blob', to: 'code.file' },
    { kind: 'code.contains', from: 'code.repository', to: 'code.file' },
    { kind: 'code.file-repository', from: 'code.file', to: 'code.repository' },
  ];
  const baseInputs = {
    edgeOutputs,
    contract: { vertices: diskContract.outputs.vertices, edges: diskContract.outputs.edges },
  };
  const runDisk = (repository: string, dir: string, commit: string): Promise<UnitResult> =>
    diskExtract({
      unitId: `disk:code.file#${repository}`,
      kind: 'code.file',
      key: {},
      inputs: { ...baseInputs, repositories: [{ repository, url: dir, root: dir, commit, shallow: false }] },
    }, dummyCtx);

  const prevGitTool = process.env['MADARCH_TOOL_GIT'];
  process.env['MADARCH_TOOL_GIT'] = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const owner = await createTestDatabaseOwner({ graphContract });
  try {
    const prod = { producer: 'disk', producerVersion: '1' };
    const outA1 = await runDisk('A', repoA, cA1);
    const outB1 = await runDisk('B', repoB, cB1);

    const aReadmeVertex = (outA1.vertices ?? []).find(v => v.kind === 'code.file' && v.key['path'] === 'README.md');
    expect(aReadmeVertex?.evidence?.source).toEqual(fileRef('A', 'README.md'));
    const bReadmeVertex = (outB1.vertices ?? []).find(v => v.kind === 'code.file' && v.key['path'] === 'README.md');
    expect(bReadmeVertex?.evidence?.source).toEqual(fileRef('B', 'README.md'));

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      const seenBlobs = new Set<string>();
      const diskVertices = [...(outA1.vertices ?? []), ...(outB1.vertices ?? [])].filter(v => {
        if (v.kind !== 'code.blob') return true;
        const d = String(v.key['digest']);
        if (seenBlobs.has(d)) return false;
        seenBlobs.add(d);
        return true;
      });
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'A' }, values: { name: 'A' }, ...prod },
          { kind: 'code.repository', key: { name: 'B' }, values: { name: 'B' }, ...prod },
          ...diskVertices.map(v => ({ ...v, evidence: wireEvidence(v.evidence), ...prod })),
          {
            kind: 'idea', key: { identifier: 'idea-from-A' }, values: { title: 'Idea from A README' },
            evidence: [{ target: blobRef(sharedDigest), source: fileRef('A', 'README.md'), locator: { path: 'README.md', commit: cA1, digest: sharedDigest, lineStart: 1, lineEnd: 1 } }],
            ...prod,
          },
          {
            kind: 'idea', key: { identifier: 'idea-from-B' }, values: { title: 'Idea from B README' },
            evidence: [{ target: blobRef(sharedDigest), source: fileRef('B', 'README.md'), locator: { path: 'README.md', commit: cB1, digest: sharedDigest, lineStart: 1, lineEnd: 1 } }],
            ...prod,
          },
          {
            kind: 'idea', key: { identifier: 'idea-from-temp' }, values: { title: 'Idea from deleted TEMP' },
            evidence: [{ target: blobRef(deletedDigest), source: fileRef('A', 'TEMP.md'), locator: { path: 'TEMP.md', commit: cA1, digest: deletedDigest, lineStart: 1, lineEnd: 1 } }],
            ...prod,
          },
        ],
        edges: [
          ...(outA1.edges ?? []).map(e => ({ ...e, evidence: wireEvidence(e.evidence), ...prod })),
          ...(outB1.edges ?? []).map(e => ({ ...e, evidence: wireEvidence(e.evidence), ...prod })),
        ],
        removals: [],
      });
    });

    expect((await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows).toEqual([]);
    expect((await vanishedCurrentEvidence(owner, graphContract, { manifest })).rows).toEqual([]);

    const cA2 = commitRepo(repoA, { 'other.ts': 'export const o = 2;\n' }, 'A c2');
    const outA2 = await runDisk('A', repoA, cA2);
    const ownA1: OwnFacts = { vertices: outA1.vertices ?? [], edges: outA1.edges ?? [] };
    const writesA2 = reconcileFacts(outA2, ownA1, {}, undefined, new Set(['code.blob']));
    expect(writesA2.some(w => w.vertex?.key['path'] === 'README.md' || w.edge?.to.key['path'] === 'README.md')).toBe(false);
    expect((await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows).toEqual([]);

    commitRepo(repoA, { 'README.md': '# Changed A README\nLine 2 changed\n' }, 'A c3 change README');
    const cA3 = removeFromRepo(repoA, 'TEMP.md', 'A c4 delete TEMP');
    const outA3 = await runDisk('A', repoA, cA3);
    const writesA3 = reconcileFacts(outA3, { vertices: outA2.vertices ?? [], edges: outA2.edges ?? [] }, {}, undefined, new Set(['code.blob']));
    expect(writesA3.some(w => w.operation === 'remove' && w.edge?.kind === 'code.blob-about' && w.edge.from.key['digest'] === sharedDigest)).toBe(true);

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: writesA3.filter(w => w.operation !== 'remove' && w.vertex !== undefined).map(w => ({ ...w.vertex!, evidence: wireEvidence(w.vertex!.evidence), ...prod })),
        edges: writesA3.filter(w => w.operation !== 'remove' && w.edge !== undefined).map(w => ({ ...w.edge!, evidence: wireEvidence(w.edge!.evidence), ...prod })),
        edgeRemovals: writesA3.filter(w => w.operation === 'remove' && w.edge !== undefined).map(w => {
          const { evidence, ...edge } = w.edge!;
          return { ...edge, ...(evidence === undefined ? {} : { evidence: wireEvidence(evidence) }), ...prod };
        }),
        removals: [],
      });
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        removals: writesA3.filter(w => w.operation === 'remove' && w.vertex !== undefined).map(w => {
          const { evidence, ...vertex } = w.vertex!;
          return { ...vertex, ...(evidence === undefined ? {} : { evidence: wireEvidence(evidence) }), ...prod };
        }),
      });
    });

    const f3All = await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true });
    const f3Page = await vanishedCurrentEvidence(owner, graphContract, { manifest });
    for (const listing of [f3All.rows, f3Page.rows]) {
      const ideaA = listing.find(r => r.kind === 'idea' && r.key['identifier'] === 'idea-from-A');
      const ideaTemp = listing.find(r => r.kind === 'idea' && r.key['identifier'] === 'idea-from-temp');
      const ideaB = listing.find(r => r.kind === 'idea' && r.key['identifier'] === 'idea-from-B');
      expect(ideaA).toBeDefined();
      expect(ideaA?.applicability).toBe('stale');
      expect(ideaA?.evidence.source).toMatchObject(fileRef('A', 'README.md'));
      expect(ideaTemp?.applicability).toBe('stale');
      expect(ideaTemp?.evidence.source).toMatchObject(fileRef('A', 'TEMP.md'));
      expect(ideaB).toBeUndefined();
    }

    const { blobUid, edgeAId, edgeBId } = await owner.transaction('snapshot', async tx => {
      const blobs = await readKindAssertions(tx, 'vertex', 'code.blob', ['digest'], { contract: graphContract });
      const bUid = blobs.find(b => b.key['digest'] === sharedDigest)!.uid;
      const rows = (await tx.query<{ id: string; repo: string }>(
        `SELECT se.id::text AS id, rn.key->>'name' AS repo
         FROM edge se
         JOIN entity sk ON sk.id=se.entity_id AND sk.name='code.blob-about'
         JOIN node bn ON bn.id=se.from_node AND bn.uid=$1::uuid
         JOIN node fn ON fn.id=se.to_node
         JOIN edge fr ON fr.from_node=fn.id
         JOIN entity rk ON rk.id=fr.entity_id AND rk.name='code.file-repository'
         JOIN node rn ON rn.id=fr.to_node`,
        [bUid])).rows;
      return {
        blobUid: bUid,
        edgeAId: rows.find(r => r.repo === 'A')!.id,
        edgeBId: rows.find(r => r.repo === 'B')!.id,
      };
    });
    const now = new Date().toISOString();
    const direct = await owner.transaction('snapshot', async tx => await readEvidenceStates(
      tx, graphContract,
      [
        { targetUid: blobUid, locator: { path: 'README.md', commit: cA1, digest: sharedDigest, lineStart: 1, lineEnd: 1 }, assertion: { operation: 'assert', validTo: null }, supportEdgeId: edgeAId },
        { targetUid: blobUid, locator: { path: 'README.md', commit: cB1, digest: sharedDigest, lineStart: 1, lineEnd: 1 }, assertion: { operation: 'assert', validTo: null }, supportEdgeId: edgeBId },
        { targetUid: blobUid, locator: { path: 'README.md', commit: cA1, digest: sharedDigest, lineStart: 1, lineEnd: 1 }, assertion: { operation: 'assert', validTo: null }, supportEdgeId: '999999999' },
      ],
      { validAt: now, recordedAt: now, contexts: [1] },
      { edgeKind: 'code.blob-about', direction: 'from' },
    ));
    expect(direct[0]).toMatchObject({ historicalValidity: 'valid', currentApplicability: 'stale', availability: 'available' });
    expect(direct[1]).toMatchObject({ historicalValidity: 'valid', currentApplicability: 'current', availability: 'available' });
    expect(direct[2]).toMatchObject({ historicalValidity: 'valid', currentApplicability: 'unknown', availability: 'available' });

    const unsupported = await unsupportedEvidenceTargets(owner, graphContract, manifest.semanticBindings, [
      { target: blobRef(sharedDigest), source: fileRef('A', 'README.md') },
      { target: blobRef(sharedDigest), source: fileRef('B', 'README.md') },
    ]);
    expect(unsupported).toEqual([{ target: blobRef(sharedDigest), source: fileRef('A', 'README.md') }]);

    const newBlob = blobRef(sha256Hex(Buffer.from('rebound B')));
    const fullRefill = reconcileFacts(
      {
        vertices: [
          { kind: 'idea', key: { identifier: 'idea-from-A' }, values: { title: 'Idea from A README' }, evidence: { target: newBlob, source: fileRef('A', 'README.md') } },
          { kind: 'idea', key: { identifier: 'idea-from-B' }, values: { title: 'Idea from B README' }, evidence: { target: newBlob, source: fileRef('B', 'README.md') } },
        ],
        end: { state: 'complete' },
      },
      {
        vertices: [
          { kind: 'idea', key: { identifier: 'idea-from-A' }, values: { title: 'Idea from A README' }, evidence: { target: blobRef(sharedDigest), source: fileRef('A', 'README.md') } },
          { kind: 'idea', key: { identifier: 'idea-from-B' }, values: { title: 'Idea from B README' }, evidence: { target: blobRef(sharedDigest), source: fileRef('B', 'README.md') } },
        ],
        edges: [],
        withdrawnEvidenceTargets: unsupported,
      },
      {},
      undefined,
      new Set(['code.blob']),
    );
    expect(fullRefill.map(w => w.vertex?.key['identifier'])).toEqual(['idea-from-A']);
  } finally {
    if (prevGitTool === undefined) delete process.env['MADARCH_TOOL_GIT'];
    else process.env['MADARCH_TOOL_GIT'] = prevGitTool;
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('Option C: legacy unbound ambiguity, re-confirmation superseding repeat, contested support, and problems classification', async () => {
  const owner = await createTestDatabaseOwner({ graphContract });
  try {
    const prod = { producer: 'fixture', producerVersion: '1' };
    const sharedText = 'Line one\nLine two\n';
    const sharedDigest = sha256Hex(Buffer.from(sharedText));
    const altText = 'Updated line\n';
    const altDigest = sha256Hex(Buffer.from(altText));

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'A' }, values: { name: 'A' }, ...prod },
          { kind: 'code.repository', key: { name: 'B' }, values: { name: 'B' }, ...prod },
          { ...fileRef('A', 'README.md'), values: { path: 'README.md' }, ...prod },
          { ...fileRef('B', 'README.md'), values: { path: 'README.md' }, ...prod },
          { kind: 'code.blob', key: { digest: sharedDigest }, values: { content: sharedText }, ...prod },
          { kind: 'code.blob', key: { digest: altDigest }, values: { content: altText }, ...prod },
          {
            kind: 'idea', key: { identifier: 'legacy-shared' }, values: { title: 'Legacy idea' },
            evidence: [{ target: blobRef(sharedDigest), locator: { path: 'README.md', digest: sharedDigest, lineStart: 1, lineEnd: 1 } }],
            ...prod,
          },
        ],
        edges: [
          { kind: 'code.blob-about', from: blobRef(sharedDigest), to: fileRef('A', 'README.md'), ...prod },
          { kind: 'code.blob-about', from: blobRef(sharedDigest), to: fileRef('B', 'README.md'), ...prod },
        ],
        removals: [],
      });
    });

    expect((await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows).toEqual([]);

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        edges: [{ kind: 'code.blob-about', from: blobRef(altDigest), to: fileRef('A', 'README.md'), ...prod }],
        edgeRemovals: [{ kind: 'code.blob-about', from: blobRef(sharedDigest), to: fileRef('A', 'README.md'), ...prod }],
        removals: [],
      });
    });

    const ambiguousRows = (await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows;
    expect(ambiguousRows.length).toBeGreaterThanOrEqual(1);
    expect(ambiguousRows.every(r => r.kind === 'idea' && r.applicability === 'unavailable' && r.reason.includes('re-verification'))).toBe(true);
    expect(ambiguousRows[0]!.state).toMatchObject({ historicalValidity: 'valid', currentApplicability: 'unknown', availability: 'available' });

    const graph = new GraphReader(owner, () => new Date().toISOString());
    const listing = await collectProblems({
      productFolder: '/fixture',
      graph,
      owner,
      manifest,
      resolve: async () => { throw new Error('test has no markdown grounds'); },
      findings: [],
      settings: manifest.problems!,
    });
    expect(listing.problems.some(p => p.text.code === 'evidenceSupportAmbiguous')).toBe(true);
    expect(enLocale.loop.problemText.evidenceSupportAmbiguous).toContain('{{subject}}');
    expect(ruLocale.loop.problemText.evidenceSupportAmbiguous).toContain('нужна перепроверка');

    const recWrites = reconcileFacts(
      {
        vertices: [{
          kind: 'idea', key: { identifier: 'legacy-shared' }, values: { title: 'Legacy idea' },
          evidence: { target: blobRef(sharedDigest), source: fileRef('B', 'README.md'), path: 'README.md', digest: sharedDigest, lineStart: 1, lineEnd: 1 },
        }],
        end: { state: 'complete' },
      },
      {
        vertices: [{
          kind: 'idea', key: { identifier: 'legacy-shared' }, values: { title: 'Legacy idea' },
          evidence: { target: blobRef(sharedDigest), path: 'README.md', digest: sharedDigest, lineStart: 1, lineEnd: 1 },
        }],
        edges: [],
      },
      {},
    );
    expect(recWrites).toHaveLength(1);
    expect(recWrites[0]!.operation).toBe('update');

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'legacy-shared' }, values: { title: 'Legacy idea' },
          evidence: [{ target: blobRef(sharedDigest), source: fileRef('B', 'README.md'), locator: { path: 'README.md', digest: sharedDigest, lineStart: 1, lineEnd: 1 } }],
          ...prod,
        }],
        removals: [],
      });
    });

    expect((await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows).toEqual([]);
    const storedEdgeRows = await owner.run(tx => tx.query<{ support_edge_id: string | null }>(
      `SELECT e.support_edge_id::text FROM edge e JOIN entity ek ON ek.id=e.entity_id AND ek.name='system.assertion-evidence'
       JOIN assertion a ON a.assertion_id=e.from_node AND a.operation='assert'
       JOIN assertion_vertex_subject av ON av.assertion_id=a.assertion_id
       JOIN edge se ON se.id=av.subject_edge_id
       JOIN node sn ON sn.id=se.to_node AND sn.key->>'identifier'='legacy-shared'
       ORDER BY a.recorded_sequence DESC`));
    expect(storedEdgeRows.rows[0]?.support_edge_id).not.toBeNull();
    expect(storedEdgeRows.rows.some(r => r.support_edge_id === null)).toBe(true);

    // Retract B too -> stale with B source; keep active altDigest + second active support on B to verify contested behavior.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        edges: [{ kind: 'code.blob-about', from: blobRef(altDigest), to: fileRef('B', 'README.md'), ...prod }],
        edgeRemovals: [{ kind: 'code.blob-about', from: blobRef(sharedDigest), to: fileRef('B', 'README.md'), ...prod }],
        removals: [],
      });
    });
    const staleNow = (await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true })).rows;
    expect(staleNow[0]).toMatchObject({ applicability: 'stale', evidence: { source: fileRef('B', 'README.md') } });
  } finally {
    await owner.close();
  }
}, 30_000);

test('Option C: writer refusals, SOURCE_FORBIDDEN, door-contract, schema rev 10->11 upgrade, and store-to-store identity resolution', async () => {
  const owner1 = await createTestDatabaseOwner({ graphContract });
  const owner2 = await createTestDatabaseOwner({ graphContract });
  try {
    const prod = { producer: 'fixture', producerVersion: '1' };
    const text = 'Alpha\nBeta\n';
    const digest = sha256Hex(Buffer.from(text));

    let repoAUid = '';
    await owner1.transaction('write', async tx => {
      const cap = await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'A' }, values: { name: 'A' }, ...prod },
          { kind: 'code.repository', key: { name: 'B' }, values: { name: 'B' }, ...prod },
          { ...fileRef('A', 'README.md'), values: { path: 'README.md' }, ...prod },
          { ...fileRef('B', 'README.md'), values: { path: 'README.md' }, ...prod },
          { kind: 'code.blob', key: { digest }, values: { content: text }, ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: blobRef(digest), to: fileRef('A', 'README.md'), ...prod },
        ],
        removals: [],
      });
      repoAUid = (await tx.query<{ uid: string }>(`SELECT uid::text FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='code.repository' AND n.key->>'name'='A'`)).rows[0]!.uid;
      expect(cap.scope.length).toBeGreaterThan(0);
    });

    await expect(owner1.transaction('write', async tx => {
      const base = await bindTestWriteCapability(tx, graphContract);
      bindWriteCapability(tx, { ...base, scope: repoAUid });
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'forbidden-source' }, values: { title: 'Out of scope' },
          evidence: [{ target: blobRef(digest), source: fileRef('B', 'README.md'), locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    })).rejects.toThrow(/SOURCE_FORBIDDEN/);

    await expect(owner1.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'no-support-edge' }, values: { title: 'No edge' },
          evidence: [{ target: blobRef(digest), source: fileRef('B', 'README.md'), locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    })).rejects.toThrow();

    await expect(owner1.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'wrong-kind' }, values: { title: 'Wrong kind' },
          evidence: [{ target: blobRef(digest), source: { kind: 'idea', key: { identifier: 'wrong-kind' } }, locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    })).rejects.toThrow();

    const door = catalogueRequests(graphContract);
    expect(() => parseRequest(door.put_entity, {
      kind: 'idea', key: { identifier: 'ok' }, values: { title: 'Ok' },
      evidence: [{ target: blobRef(digest), source: fileRef('A', 'README.md'), locator: { digest } }],
    })).not.toThrow();
    expect(() => parseRequest(door.put_entity, {
      kind: 'idea', key: { identifier: 'bad-source-kind' }, values: { identifier: 'bad-source-kind', title: 'Bad' },
      evidence: [{ target: blobRef(digest), source: { kind: 'idea', key: { identifier: 'bad' } }, locator: { digest } }],
    })).toThrow();
    expect(() => parseRequest(door.put_entity, {
      kind: 'idea', key: { identifier: 'bad-keyedge' }, values: { identifier: 'bad-keyedge', title: 'Bad' },
      evidence: [{ target: blobRef(digest), source: { kind: 'code.file', key: { path: 'README.md' } }, locator: { digest } }],
    })).toThrow();

    await owner1.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'keep-me' }, values: { title: 'Keep' },
          evidence: [{ target: blobRef(digest), locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    });
    await owner1.run(async tx => {
      await tx.query('DROP INDEX IF EXISTS edge_support_edge');
      await tx.query('ALTER TABLE edge DROP COLUMN IF EXISTS support_edge_id');
      await tx.query(`UPDATE madarch_meta.schema_stamp SET stamp='10' WHERE name='one-graph-revision'`);
    });
    const upgraded = await prepareGraphSchema(owner1, graphContract, { preserveExisting: true });
    expect(upgraded.reset).toBe(false);
    expect((await owner1.run(tx => tx.query<{ stamp: string }>(`SELECT stamp FROM madarch_meta.schema_stamp WHERE name='one-graph-revision'`))).rows[0]?.stamp).toBe(String(SCHEMA_REVISION));
    const preserved = await owner1.run(tx => tx.query<{ count: string; null_count: string }>(
      `SELECT count(*)::text AS count, count(*) FILTER (WHERE e.support_edge_id IS NULL)::text AS null_count
       FROM edge e JOIN entity k ON k.id=e.entity_id AND k.name='system.assertion-evidence'`));
    expect(Number(preserved.rows[0]!.count)).toBeGreaterThanOrEqual(1);
    expect(preserved.rows[0]!.null_count).toBe(preserved.rows[0]!.count);

    await owner2.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'X' }, values: { name: 'X' }, ...prod },
          { kind: 'code.repository', key: { name: 'A' }, values: { name: 'A' }, ...prod },
          { kind: 'code.repository', key: { name: 'B' }, values: { name: 'B' }, ...prod },
          { ...fileRef('X', 'pad1.md'), values: { path: 'pad1.md' }, ...prod },
          { ...fileRef('X', 'pad2.md'), values: { path: 'pad2.md' }, ...prod },
          { ...fileRef('A', 'README.md'), values: { path: 'README.md' }, ...prod },
          { ...fileRef('B', 'README.md'), values: { path: 'README.md' }, ...prod },
          { kind: 'code.blob', key: { digest }, values: { content: text }, ...prod },
        ],
        edges: [
          { kind: 'code.blob-about', from: blobRef(digest), to: fileRef('B', 'README.md'), ...prod },
        ],
        removals: [],
      });
    });
    await expect(owner2.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'transferred' }, values: { title: 'Transferred' },
          evidence: [{ target: blobRef(digest), source: fileRef('A', 'README.md'), locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    })).rejects.toThrow();

    await owner2.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        edges: [{ kind: 'code.blob-about', from: blobRef(digest), to: fileRef('A', 'README.md'), ...prod }],
        removals: [],
      });
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{
          kind: 'idea', key: { identifier: 'transferred' }, values: { title: 'Transferred' },
          evidence: [{ target: blobRef(digest), source: fileRef('A', 'README.md'), locator: { path: 'README.md', digest } }],
          ...prod,
        }],
        removals: [],
      });
    });
    const edge1 = await owner1.run(tx => tx.query<{ id: string }>(
      `SELECT se.id::text FROM edge se JOIN entity sk ON sk.id=se.entity_id AND sk.name='code.blob-about'
       JOIN node fn ON fn.id=se.to_node JOIN edge fr ON fr.from_node=fn.id JOIN entity rk ON rk.id=fr.entity_id AND rk.name='code.file-repository'
       JOIN node rn ON rn.id=fr.to_node AND rn.key->>'name'='A'`));
    const store2Bound = await owner2.run(tx => tx.query<{ support_edge_id: string | null; repo: string }>(
      `SELECT e.support_edge_id::text, rn.key->>'name' AS repo
       FROM edge e JOIN entity k ON k.id=e.entity_id AND k.name='system.assertion-evidence'
       JOIN edge se ON se.id=e.support_edge_id
       JOIN node fn ON fn.id=se.to_node JOIN edge fr ON fr.from_node=fn.id JOIN entity rk ON rk.id=fr.entity_id AND rk.name='code.file-repository'
       JOIN node rn ON rn.id=fr.to_node`));
    expect(store2Bound.rows[0]?.repo).toBe('A');
    expect(store2Bound.rows[0]?.support_edge_id).not.toBe(edge1.rows[0]?.id);
  } finally {
    await owner1.close();
    await owner2.close();
  }
}, 30_000);

test('Option C: agent citation verification, bare uid refusal, submit cache isolation across A and B, and bundled plugins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4529-plugins-'));
  try {
    const content = 'first line\nsecond line\n';
    const digest = sha256Hex(Buffer.from(content));
    const verifyCalls: string[] = [];
    const submission = createAgentSubmission({
      unitId: 'unit',
      outputs: { vertices: [{ kind: 'idea', key: ['identifier'], fields: [{ name: 'title', type: 'text', required: false, meaning: 'title', example: 'T' }] }], edges: [] },
      evidenceContracts: [{ name: 'code.blob', evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } }],
      readValue: async (_kind, _key, field) => field === 'content' ? content : null,
      verifyEvidenceLocator: async ev => {
        verifyCalls.push(JSON.stringify(ev.source ?? null));
        return ev.source?.keyEdges?.['code.file-repository']?.key['name'] === 'A';
      },
      commit: async operation => ({ receipt: 'r1', written: operation.vertices?.length ?? 0, duplicate: false }),
    });
    const acceptedA = await submission.submit({
      vertices: [{
        kind: 'idea', key: { identifier: 'ok-A' }, values: { title: 'Ok A' },
        evidence: { target: blobRef(digest), source: fileRef('A', 'README.md'), path: 'README.md', commit: '1'.repeat(40), digest, lineStart: 1, lineEnd: 1 },
      }],
    });
    expect(acceptedA.answer).toMatchObject({ committed: 1 });
    const rejectedB = await submission.submit({
      vertices: [{
        kind: 'idea', key: { identifier: 'bad-B' }, values: { title: 'Bad B' },
        evidence: { target: blobRef(digest), source: fileRef('B', 'README.md'), path: 'README.md', commit: '1'.repeat(40), digest, lineStart: 1, lineEnd: 1 },
      }],
    });
    expect(rejectedB.answer).toMatchObject({ committed: 0, items: [{ status: 'rejected', reason: 'its locator does not match the authorized pinned source' }] });
    expect(verifyCalls.length).toBe(2);
    const bareSourceUid = await submission.submit({
      vertices: [{
        kind: 'idea', key: { identifier: 'bare-uid' }, values: { title: 'Bare uid' },
        evidence: { target: blobRef(digest), source: { uid: '019a0000-0000-7000-8000-000000000099' } as never, path: 'README.md', digest },
      }],
    });
    expect(bareSourceUid.answer).toMatchObject({ committed: 0, items: [{ status: 'rejected', code: 'EVIDENCE_INVALID' }] });

    const repoDir = join(root, 'repoA');
    const cA = initRepo(repoDir, { 'README.md': content }, 'init A');
    const pins: RepositoryPin[] = [{ id: 'A', root: repoDir, form: 'code', commit: cA }];
    const paths = attemptPaths(
      { identity: { own: '', linked: ['A'] }, snapshots: createGitSnapshotSource(pins), exclusions: [], readText: async () => undefined, readPinnedText: async () => undefined },
      () => true,
      async (_file, _range, forSubmission) => !forSubmission ? undefined : {
        target: blobRef(digest),
        source: fileRef('A', 'README.md'),
        digest, path: 'README.md', commit: cA,
      },
    );
    expect(await paths.verifiesCitation({
      target: blobRef(digest), source: fileRef('A', 'README.md'), digest, path: 'README.md', commit: cA, lineStart: 1, lineEnd: 1,
    }, {} as never)).toBe(true);
    expect(await paths.verifiesCitation({
      target: blobRef(digest), source: fileRef('B', 'README.md'), digest, path: 'README.md', commit: cA, lineStart: 1, lineEnd: 1,
    }, {} as never)).toBe(false);
    expect(await paths.verifiesCitation({
      target: blobRef(digest), digest, path: 'README.md', commit: cA, lineStart: 1, lineEnd: 1,
    }, {} as never)).toBe(false);

    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    const mkCtx = (files: { kind: string; key: Record<string, unknown>; keyEdges: Record<string, unknown>; blob: string; text: string }[]): ExtractContext => ({
      signal: new AbortController().signal, progress: () => {}, heartbeat: () => {},
      facts: { apply: unused }, reconcile: unused, agent: unused,
      read: async req => {
        const hit = files.find(f => f.blob === req.blob);
        return hit === undefined ? { text: '', lines: 0, bytes: 0, binary: false } : { text: hit.text, lines: hit.text.split('\n').length, bytes: Buffer.byteLength(hit.text), binary: false };
      },
      graph: {
        ownFacts: async () => ({ vertices: [], edges: [] }),
        files: async () => files.map(f => ({ kind: f.kind, key: f.key, keyEdges: f.keyEdges })) as never,
        value: async (kind, key) => (kind === 'code.blob' ? key['digest'] : files.find(f => f.key['path'] === key['path'])?.blob ?? null) as never,
        removedEnds: async () => ({ rows: [] }),
        unevidenced: async () => ({ rows: [] }),
      },
    });

    const glossaryText = '**Glossary Term**: A precise product term.\n';
    const gFile = { kind: 'code.file', key: { path: 'docs/glossary.md' }, keyEdges: { 'code.file-repository': repoRef('A') }, blob: 'g1', text: glossaryText };
    const gRes = await glossaryExtract({ unitId: 'g', kind: 'doc.term', key: {}, inputs: { pattern: '**/*.md' } } as Unit, mkCtx([gFile]));
    expect(gRes.vertices?.some(v => v.kind === 'doc.term' && v.evidence?.target.kind === 'code.blob' && v.evidence.source?.key['path'] === 'docs/glossary.md')).toBe(true);

    const testText = 'quarantined("madarch-x1", test, "flaky", "' + 'a'.repeat(40) + '")("flaky case", () => {});\n';
    const qFile = { kind: 'code.file', key: { path: 'test/sample.test.ts' }, keyEdges: { 'code.file-repository': repoRef('A') }, blob: 'q1', text: testText };
    const qRes = await quarantineExtract({ unitId: 'q', kind: 'code.test-quarantine', key: {}, inputs: { edgeOutputs: [] } } as Unit, mkCtx([qFile]));
    expect(qRes.vertices?.some(v => v.kind === 'code.test-quarantine' && v.evidence?.target.kind === 'code.blob' && v.evidence.source?.key['path'] === 'test/sample.test.ts')).toBe(true);

    const stubDir = join(root, 'plugin-stubs');
    mkdirSync(stubDir, { recursive: true });
    const sdkPath = fileURLToPath(new URL('../src/plugin-sdk.ts', import.meta.url));
    const loadPlugin = async (pluginName: 'imports' | 'db-schema', stubCode: string) => {
      const dir = join(stubDir, pluginName);
      mkdirSync(dir, { recursive: true });
      const pluginPath = fileURLToPath(new URL(`../plugins/${pluginName}/`, import.meta.url));
      for (const entry of readdirSync(pluginPath)) {
        if (entry === 'main.ts') continue;
        symlinkSync(join(pluginPath, entry), join(dir, entry));
      }
      writeFileSync(join(dir, 'sdk.ts'), stubCode);
      const src = readFileSync(join(pluginPath, 'main.ts'), 'utf8').replace("from 'madarch-plugin-sdk'", "from './sdk.ts'");
      writeFileSync(join(dir, 'main.ts'), src);
      await import(join(dir, 'main.ts'));
      return (await import(join(dir, 'sdk.ts')) as { plugin: { extract(u: Unit, c: ExtractContext): Promise<UnitResult> } }).plugin;
    };

    const importsPlugin = await loadPlugin('imports', `export { codePointOrder, fileInOutputScope, graphFileBlobs, planFileOutput } from ${JSON.stringify(sdkPath)};\nexport let plugin;\nexport async function definePlugin(v) { plugin = v; }`);
    const iFile = { kind: 'code.file', key: { path: 'src/a.ts' }, keyEdges: { 'code.file-repository': repoRef('A') }, blob: 'i1', text: 'import x from "pkg-x";\n' };
    const iRes = await importsPlugin.extract({ unitId: 'imp', kind: 'code.file', key: {}, inputs: { edgeOutputs: [{ kind: 'code.imports-package', from: 'code.file', to: 'code.package' }] } } as Unit, mkCtx([iFile]));
    expect(iRes.edges?.every(e => e.evidence === undefined || e.evidence.source?.key['path'] === 'src/a.ts')).toBe(true);
    expect(iRes.edges?.some(e => e.evidence?.source?.keyEdges?.['code.file-repository']?.key['name'] === 'A')).toBe(true);

    const dbSchemaPlugin = await loadPlugin('db-schema', `export { codePointOrder, graphFileBlobs, PLUGIN_MESSAGE_BYTES } from ${JSON.stringify(sdkPath)};\nexport let plugin;\nexport async function definePlugin(v) { plugin = v; }`);
    const sFile = { kind: 'code.file', key: { path: 'schema.ts' }, keyEdges: { 'code.file-repository': repoRef('A') }, blob: 's1', text: 'const sql = "CREATE TABLE demo_users (id integer PRIMARY KEY)";\n' };
    const sRes = await dbSchemaPlugin.extract({ unitId: 'dbs', kind: 'code.table', key: {}, inputs: { patterns: ['schema.ts'] } } as Unit, mkCtx([sFile]));
    expect(sRes.vertices?.some(v => v.kind === 'code.table' && v.evidence?.target.kind === 'code.blob' && v.evidence.source?.key['path'] === 'schema.ts')).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
