/**
 * ALX-4529 regression:
 * - Unchanged folder subtrees (e.g. wiki/starlight/src) bind to their own Merkle snapshot digest rather than a global
 *   repository inventory snapshot, so a commit updating unrelated files keeps unchanged directory assertions current (0 vs avalanche).
 * - Equal-value facts whose old evidence was withdrawn in the same pass rebind cleanly via reconcileFacts.
 * - Real lost/unavailable support STILL produces grouped/localized evidence-applicability findings (never bug / code.blob/:1).
 * - Historical removed files (blob=null) carry removed=true in pinnedTextCorpusIn and are excluded from active snapshots.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { gitEnv } from './git-env.js';
import { extract as diskExtract } from '../plugins/disk/main.js';
import diskContract from '../plugins/disk/contract.json';
import { reconcileFacts, type UnitResult } from '../src/plugin-sdk.js';
import { unsupportedEvidenceTargets } from '../src/graph/producer-facts.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { vanishedCurrentEvidence, pinnedTextCorpusIn } from '../src/graph/records.js';
import { sha256Hex } from '../src/graph/digest.js';
import { collectProblems } from '../src/problems/index.js';
import { defaultSettings } from '../src/problems/types.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { pinnedTextRepositorySnapshot } from '../src/knowledge/pinned-text-revision.js';
import { STARTER_PROBLEM_RULES } from './catalog-data-fixture.js';
import enLocale from '../wiki/app/src/locales/en.json';
import ruLocale from '../wiki/app/src/locales/ru.json';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim();
}

const graphContract: GraphContract = withManifestContract({
  vertex: [
    { name: 'code.repository', table: generatedTableName('code.repository', 'vertex'), key: ['name'], capability: 'fixture', fields: [{ name: 'name', type: 'text' }] },
    { name: 'code.commit', table: generatedTableName('code.commit', 'vertex'), key: ['hash'], capability: 'fixture', fields: [{ name: 'hash', type: 'text' }] },
    { name: 'code.directory', table: generatedTableName('code.directory', 'vertex'), key: ['path'], keyEdges: [{ role: 'repository', edge: 'code.directory-repository', direction: 'from', onDelete: 'cascade' }], capability: 'fixture', fields: [{ name: 'path', type: 'text' }] },
    { name: 'code.file', table: generatedTableName('code.file', 'vertex'), key: ['path'], capability: 'fixture', fields: [{ name: 'path', type: 'text' }, { name: 'blob', type: 'text' }, { name: 'mode', type: 'text' }, { name: 'form', type: 'text' }, { name: 'bytes', type: 'integer' }] },
    {
      name: 'code.blob', table: generatedTableName('code.blob', 'vertex'), key: ['digest'], capability: 'fixture',
      fields: [{ name: 'digest', type: 'text' }, { name: 'content', type: 'text' }],
      evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' },
    },
    { name: 'idea', table: generatedTableName('idea', 'vertex'), key: ['identifier'], capability: 'fixture', fields: [{ name: 'identifier', type: 'text' }, { name: 'title', type: 'text' }] },
  ],
  edge: [
    { name: 'code.blob-about', from: ['code.blob'], to: ['code.file', 'code.directory', 'code.repository'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'about', in: 'snapshot' }, ru: { out: 'о', in: 'снимок' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.repository-as-is', from: ['code.repository'], to: ['code.commit'], cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'as is', in: 'repo' }, ru: { out: 'ревизия', in: 'репо' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.directory-repository', from: ['code.directory'], to: ['code.repository'], cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'in', in: 'has' }, ru: { out: 'в', in: 'каталог' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.contains', from: ['code.repository', 'code.directory'], to: ['code.directory', 'code.file'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'contains', in: 'in' }, ru: { out: 'содержит', in: 'в' } }, fields: [], repeats: false, capability: 'fixture' },
    { name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'in', in: 'has' }, ru: { out: 'в', in: 'файл' } }, fields: [], repeats: false, capability: 'fixture' },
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
    ['repository', { role: 'repository', kind: 'code.repository', fields: { name: 'name' }, edges: { asIs: { kind: 'code.repository-as-is', direction: 'from' } }, line: 1 }],
    ['commit', { role: 'commit', kind: 'code.commit', fields: { hash: 'hash' }, line: 1 }],
    ['file', { role: 'file', kind: 'code.file', fields: { path: 'path', blob: 'blob', mode: 'mode', form: 'form', bytes: 'bytes' }, edges: { repository: { kind: 'code.file-repository', direction: 'from' } }, line: 1 }],
    ['evidence-support', { role: 'evidence-support', kind: 'code.blob', fields: {}, edges: { about: { kind: 'code.blob-about', direction: 'from' } }, line: 1 }],
  ]),
} as unknown as KindsManifest;

test('disk Merkle directory evidence stays unchanged across revisions while preserving real findings and deleted history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4529-rev-'));
  const repo = join(root, 'repo');
  const env = gitEnv(SAMPLE_IDENTITY);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (msg: string) => {
    execFileSync('git', ['-C', repo, 'add', '-A'], { env });
    execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env });
    return git(repo, 'rev-parse', 'HEAD');
  };

  mkdirSync(join(repo, 'wiki/starlight/src/sub'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'wiki/starlight/src/index.ts'), 'export const index = 1;\n');
  writeFileSync(join(repo, 'wiki/starlight/src/sub/page.ts'), 'export const page = "hello";\n');
  writeFileSync(join(repo, 'src/changed.ts'), 'export const v = 1;\n');
  writeFileSync(join(repo, 'src/removed.ts'), 'export const gone = 1;\n');
  const c1 = commit('c1');

  writeFileSync(join(repo, 'src/changed.ts'), 'export const v = 2;\n');
  rmSync(join(repo, 'src/removed.ts'));
  const c2 = commit('c2');
  expect(git(repo, 'rev-parse', `${c1}:wiki/starlight/src`)).toBe(git(repo, 'rev-parse', `${c2}:wiki/starlight/src`));

  const unused = async (): Promise<never> => { throw new Error('unexpected host call'); };
  const dummyCtx = { signal: new AbortController().signal, progress: () => {}, heartbeat: () => {}, facts: { apply: unused }, reconcile: unused, agent: unused, read: unused, graph: { ownFacts: unused, files: unused, value: unused, removedEnds: unused, unevidenced: unused } };
  const edgeOutputs = [
    { kind: 'code.blob-about', from: 'code.blob', to: 'code.directory' },
    { kind: 'code.blob-about', from: 'code.blob', to: 'code.file' },
    { kind: 'code.contains', from: 'code.directory', to: 'code.directory' },
    { kind: 'code.contains', from: 'code.directory', to: 'code.file' },
    { kind: 'code.contains', from: 'code.repository', to: 'code.directory' },
    { kind: 'code.directory-repository', from: 'code.directory', to: 'code.repository' },
  ];
  const baseInputs = {
    edgeOutputs,
    contract: { vertices: diskContract.outputs.vertices, edges: diskContract.outputs.edges },
  };

  const prevGitTool = process.env['MADARCH_TOOL_GIT'];
  process.env['MADARCH_TOOL_GIT'] = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  let dirOut1: UnitResult, dirOut2: UnitResult;
  try {
    dirOut1 = await diskExtract({ unitId: 'd1', kind: 'code.directory', key: {}, inputs: { ...baseInputs, repositories: [{ repository: 'repo', url: repo, root: repo, commit: c1, shallow: false }] } }, dummyCtx);
  dirOut2 = await diskExtract({ unitId: 'd2', kind: 'code.directory', key: {}, inputs: { ...baseInputs, repositories: [{ repository: 'repo', url: repo, root: repo, commit: c2, shallow: false }] } }, dummyCtx);
  } finally {
    if (prevGitTool === undefined) delete process.env['MADARCH_TOOL_GIT'];
    else process.env['MADARCH_TOOL_GIT'] = prevGitTool;
  }

  const dirEvidence = (res: UnitResult, path: string) =>
    res.vertices?.find(v => v.kind === 'code.directory' && v.key['path'] === path)?.evidence?.target.key['digest'];
  const edgeEvidence = (res: UnitResult, kind: string, path: string) =>
    res.edges?.find(e => e.kind === kind && e.to.key['path'] === path)?.evidence?.target.key['digest'];

  // Unchanged directory wiki/starlight/src keeps its exact Merkle blob evidence across c1 -> c2 (both vertex and code.contains edge).
  expect(dirEvidence(dirOut1, 'wiki/starlight/src')).toBeDefined();
  expect(dirEvidence(dirOut1, 'wiki/starlight/src')).toBe(dirEvidence(dirOut2, 'wiki/starlight/src'));
  expect(edgeEvidence(dirOut1, 'code.contains', 'wiki/starlight/src')).toBeDefined();
  expect(edgeEvidence(dirOut1, 'code.contains', 'wiki/starlight/src')).toBe(dirEvidence(dirOut1, 'wiki/starlight/src'));
  expect(edgeEvidence(dirOut1, 'code.contains', 'wiki/starlight/src')).toBe(edgeEvidence(dirOut2, 'code.contains', 'wiki/starlight/src'));
  // Modified directory src DOES rotate its Merkle snapshot evidence.
  expect(dirEvidence(dirOut1, 'src')).not.toBe(dirEvidence(dirOut2, 'src'));

  // reconcileFacts rebinds equal-value facts when the previous evidence target belonged to code.repository (already retracted upstream).
  const parentRepo = { kind: 'code.repository', key: { name: 'repo' } };
  const oldInv = { kind: 'code.blob', key: { digest: 'old-inv' } };
  const newDirSnap = { kind: 'code.blob', key: { digest: 'new-dir-snap' } };
  const dirEntity = { kind: 'code.directory', key: { path: 'wiki/starlight/src' }, keyEdges: { 'code.directory-repository': parentRepo } };
  const containsEdge = { kind: 'code.contains', from: { kind: 'code.directory', key: { path: 'wiki/starlight' }, keyEdges: { 'code.directory-repository': parentRepo } }, to: dirEntity };
  const reboundWrites = reconcileFacts(
    {
      vertices: [{ ...dirEntity, values: { path: 'wiki/starlight/src' }, evidence: { target: newDirSnap } }],
      edges: [
        { ...containsEdge, values: {}, evidence: { target: newDirSnap } },
        { kind: 'code.blob-about', from: newDirSnap, to: dirEntity, values: {} },
      ],
      end: { state: 'complete' },
    },
    {
      vertices: [{ ...dirEntity, values: { path: 'wiki/starlight/src' }, evidence: { target: oldInv } }],
      edges: [{ ...containsEdge, values: {}, evidence: { target: oldInv } }],
      withdrawnEvidenceTargets: [oldInv],
    },
    { repository: 'repo', commit: c2, parent: parentRepo },
    undefined,
    new Set(['code.blob']),
  );
  expect(reboundWrites.some(w => w.operation === 'update' && w.vertex?.key['path'] === 'wiki/starlight/src' && w.evidence?.target.key['digest'] === 'new-dir-snap')).toBe(true);
  expect(reboundWrites.some(w => w.operation === 'update' && w.edge?.kind === 'code.contains' && w.evidence?.target.key['digest'] === 'new-dir-snap')).toBe(true);

  // Verify graph evidence convergence, grouped Problems UI output, and historical removed file filtering in PG.
  const owner = await createTestDatabaseOwner({ graphContract });
  try {
    const dirBody = JSON.stringify({ path: 'wiki/starlight/src' });
    const dirDigest = sha256Hex(Buffer.from(dirBody));
    const oldBody = JSON.stringify({ old: true });
    const oldDigest = sha256Hex(Buffer.from(oldBody));
    const missingDigest = sha256Hex(Buffer.from('missing immutable bytes'));
    const prod = { producer: 'disk', producerVersion: '1' };
    const dirKey = { path: 'wiki/starlight/src' };

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'repo' }, values: { name: 'repo' }, ...prod },
          { kind: 'code.commit', key: { hash: c1 }, values: { hash: c1 }, ...prod },
          { kind: 'code.commit', key: { hash: c2 }, values: { hash: c2 }, ...prod },
          { kind: 'code.blob', key: { digest: dirDigest }, values: { content: dirBody }, ...prod },
          { kind: 'code.blob', key: { digest: oldDigest }, values: { content: oldBody }, ...prod },
          { kind: 'code.blob', key: { digest: missingDigest }, values: { content: 'missing immutable bytes' }, ...prod },
          { kind: 'code.directory', key: dirKey, keyEdges: { repository: { kind: 'code.repository', key: { name: 'repo' } } }, values: { path: 'wiki/starlight/src' }, evidence: [{ target: { kind: 'code.blob', key: { digest: dirDigest } }, locator: { path: 'wiki/starlight/src' } }], ...prod },
          { kind: 'code.file', key: { path: 'wiki/starlight/src/index.ts' }, values: { blob: git(repo, 'rev-parse', `${c2}:wiki/starlight/src/index.ts`), mode: '100644', form: 'text', bytes: 24 }, evidence: [{ target: { kind: 'code.blob', key: { digest: dirDigest } }, locator: { path: 'wiki/starlight/src/index.ts' } }], ...prod },
          { kind: 'code.file', key: { path: 'src/removed.ts' }, values: { mode: '100644', form: 'text', bytes: 23 }, ...prod },
          { kind: 'code.file', key: { path: 'src/stale-about.ts' }, values: { mode: '100644', form: 'text', bytes: 10 }, ...prod },
          { kind: 'idea', key: { identifier: 'real-unavailable' }, values: { title: 'Unavailable evidence' }, evidence: [{ target: { kind: 'code.blob', key: { digest: missingDigest } }, locator: { path: 'src/removed.ts' } }], ...prod },
          { kind: 'idea', key: { identifier: 'real-stale' }, values: { title: 'Stale evidence' }, evidence: [{ target: { kind: 'code.blob', key: { digest: oldDigest } }, locator: { path: 'src/changed.ts' } }], ...prod },
        ],
        edges: [
          { kind: 'code.repository-as-is', from: { kind: 'code.repository', key: { name: 'repo' } }, to: { kind: 'code.commit', key: { hash: c2 } }, values: {}, ...prod },
          { kind: 'code.file-repository', from: { kind: 'code.file', key: { path: 'wiki/starlight/src/index.ts' } }, to: { kind: 'code.repository', key: { name: 'repo' } }, values: {}, ...prod },
          { kind: 'code.file-repository', from: { kind: 'code.file', key: { path: 'src/removed.ts' } }, to: { kind: 'code.repository', key: { name: 'repo' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: dirDigest } }, to: { kind: 'code.directory', key: dirKey, keyEdges: { repository: { kind: 'code.repository', key: { name: 'repo' } } } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: dirDigest } }, to: { kind: 'code.file', key: { path: 'wiki/starlight/src/index.ts' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: oldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-about.ts' } }, values: {}, ...prod },
        ],
        removals: [],
      });
    });

    // Rotate src/stale-about.ts to a newer blob snapshot so oldDigest becomes genuinely 'stale' while the file stays live.
    const newAboutBody = JSON.stringify({ updated: true });
    const newAboutDigest = sha256Hex(Buffer.from(newAboutBody));
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [{ kind: 'code.blob', key: { digest: newAboutDigest }, values: { content: newAboutBody }, ...prod }],
        edges: [{ kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: newAboutDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-about.ts' } }, values: {}, ...prod }],
        edgeRemovals: [{ kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: oldDigest } }, to: { kind: 'code.file', key: { path: 'src/stale-about.ts' } }, ...prod }],
        removals: [],
      });
    });

    // Simulate old snapshot evidence superseded on the directory while history retains old assertion-evidence links:
    // the current code.blob-about sibling keeps code.directory from spawning false warnings, while unreplaced idea links DO warn.
    const evidence = await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true });
    expect(evidence.rows.filter(r => r.kind === 'code.directory')).toEqual([]);
    expect(evidence.rows.some(r => r.kind === 'idea' && r.key['identifier'] === 'real-unavailable')).toBe(true);
    expect(evidence.rows.some(r => r.kind === 'idea' && r.key['identifier'] === 'real-stale')).toBe(true);

    const graph = new GraphReader(owner, () => new Date().toISOString());
    const listing = await collectProblems({
      productFolder: root, owner, manifest, graph, settings: manifest.problems!, resolve: async () => { throw new Error('test has no markdown grounds'); }, findings: [],
    });
    const evProblems = listing.problems.filter(p => p.rule === 'evidence-applicability');
    expect(evidence.rows.filter(r => r.kind === 'code.file')).toEqual([]);
    // real-stale's multiple stale assertions ($exists + title) group into 1 problem; real-unavailable stays visible per broken assertion.
    const staleProblems = evProblems.filter(p => p.entity?.key?.includes('real-stale'));
    const unavailProblems = evProblems.filter(p => p.entity?.key?.includes('real-unavailable'));
    expect(staleProblems).toHaveLength(1);
    expect(staleProblems[0]!.text).toMatchObject({ code: 'evidenceStale', args: { count: 2 } });
    expect(staleProblems[0]!.severity).toBe('minor');
    expect(unavailProblems.length).toBeGreaterThanOrEqual(1);
    expect(unavailProblems.every(p => p.text.code === 'evidenceSupportMissing')).toBe(true);
    expect(unavailProblems.every(p => p.text.args?.['reason'] === undefined)).toBe(true);
    expect(ruLocale.loop.problemText.evidenceSupportMissing).not.toContain('{{reason}}');
    expect(listing.notes.some(n => n.textKey === 'documentsRetired')).toBe(false);
    expect(evProblems.every(p => p.section === 'wiki' && p.sonar === 'code-smell')).toBe(true);
    expect(evProblems.every(p => !p.place.label.includes('code.blob/:1'))).toBe(true);

    // Removed historical file (blob: null) carries removed: true and is excluded from active pinnedText snapshots.
    const corpus = await owner.transaction('snapshot', tx => pinnedTextCorpusIn(tx, ['repo'], manifest));
    const files = corpus.files.get('repo') ?? [];
    const removed = files.find(f => f.path === 'src/removed.ts');
    expect(removed?.blob).toBeNull();
    expect(removed?.removed).toBe(true);
    const snapshot = pinnedTextRepositorySnapshot({ repository: 'repo', commit: c2 }, files, []);
    expect(snapshot.map(f => f.path)).toEqual(['wiki/starlight/src/index.ts']);

    expect(enLocale.loop.rule['evidence-applicability']).toBeTruthy();
    expect(ruLocale.loop.rule['evidence-applicability']).toBeTruthy();
    expect(enLocale.loop.problemText.evidenceStale).toBeTruthy();
    expect(ruLocale.loop.problemText.evidenceStale).toBeTruthy();
    expect(enLocale.overview.fillStopped).toBeTruthy();
    expect(ruLocale.overview.fillStopped).toBeTruthy();
  } finally {
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);


test('old-graph repository inventory transition rebinds unchanged directories and suppresses superseded repo snapshot findings', async () => {
  const owner = await createTestDatabaseOwner({ graphContract });
  try {
    const prod = { producer: 'disk', producerVersion: '1' };
    const repoKey = { name: 'repo' };
    const repoEntity = { kind: 'code.repository', key: repoKey };
    const dirParentKey = { path: 'wiki' };
    const dirKey = { path: 'wiki/starlight/src' };
    const dirEntity = { kind: 'code.directory', key: dirKey, keyEdges: { repository: repoEntity } };
    const dirParentEntity = { kind: 'code.directory', key: dirParentKey, keyEdges: { repository: repoEntity } };

    const invOldBody = JSON.stringify({ inv: 'c1' });
    const invOldDigest = sha256Hex(Buffer.from(invOldBody));
    const invNewBody = JSON.stringify({ inv: 'c2' });
    const invNewDigest = sha256Hex(Buffer.from(invNewBody));
    const dirSnapBody = JSON.stringify({ repository: 'repo', path: 'wiki/starlight/src', entries: [['blob', 'index.ts', '100644', 'abc']] });
    const dirSnapDigest = sha256Hex(Buffer.from(dirSnapBody));

    const invOldRef = { kind: 'code.blob', key: { digest: invOldDigest } };
    const dirSnapRef = { kind: 'code.blob', key: { digest: dirSnapDigest } };

    // 1. Seed old graph: directory and code.contains stand on invOld (whose code.blob-about -> code.repository).
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: repoKey, values: { name: 'repo' }, ...prod },
          { kind: 'code.commit', key: { hash: 'c1' }, values: { hash: 'c1' }, ...prod },
          { kind: 'code.commit', key: { hash: 'c2' }, values: { hash: 'c2' }, ...prod },
          { kind: 'code.blob', key: { digest: invOldDigest }, values: { content: invOldBody }, ...prod },
          { kind: 'code.blob', key: { digest: invNewDigest }, values: { content: invNewBody }, ...prod },
          { kind: 'code.directory', key: dirParentKey, keyEdges: { repository: repoEntity }, values: { path: 'wiki' }, evidence: [{ target: invOldRef, locator: { path: 'wiki' } }], ...prod },
          { kind: 'code.directory', key: dirKey, keyEdges: { repository: repoEntity }, values: { path: 'wiki/starlight/src' }, evidence: [{ target: invOldRef, locator: { path: 'wiki/starlight/src' } }], ...prod },
          { kind: 'idea', key: { identifier: 'stale-other' }, values: { title: 'Independent stale idea' }, evidence: [{ target: invOldRef, locator: { path: 'README.md' } }], ...prod },
        ],
        edges: [
          { kind: 'code.repository-as-is', from: repoEntity, to: { kind: 'code.commit', key: { hash: 'c1' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: invOldRef, to: repoEntity, values: {}, ...prod },
          { kind: 'code.directory-repository', from: dirParentEntity, to: repoEntity, values: {}, ...prod },
          { kind: 'code.directory-repository', from: dirEntity, to: repoEntity, values: {}, ...prod },
          { kind: 'code.contains', from: dirParentEntity, to: dirEntity, values: {}, evidence: [{ target: invOldRef, locator: { path: 'wiki/starlight/src' } }], ...prod },
        ],
        removals: [],
      });
    });

    // 2. Repository turn rotates invOld -> invNew (retracting code.blob-about(invOld -> code.repository)).
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        edges: [
          { kind: 'code.repository-as-is', from: repoEntity, to: { kind: 'code.commit', key: { hash: 'c2' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: invNewDigest } }, to: repoEntity, values: {}, ...prod },
        ],
        edgeRemovals: [
          { kind: 'code.repository-as-is', from: repoEntity, to: { kind: 'code.commit', key: { hash: 'c1' } }, ...prod },
          { kind: 'code.blob-about', from: invOldRef, to: repoEntity, ...prod },
        ],
        removals: [],
      });
    });

    // 3. unsupportedEvidenceTargets detects that invOld has lost its active code.blob-about support even without edges in code.directory's ownFacts.
    const withdrawn = await unsupportedEvidenceTargets(owner, graphContract, manifest.semanticBindings, [invOldRef]);
    expect(withdrawn).toEqual([invOldRef]);

    // 4. Directory turn reconciles equal-value directory and code.contains onto dirSnapRef (code.blob-about -> code.directory).
    const dirWrites = reconcileFacts(
      {
        vertices: [
          { ...dirParentEntity, values: { path: 'wiki' }, evidence: { target: dirSnapRef, path: 'wiki' } },
          { ...dirEntity, values: { path: 'wiki/starlight/src' }, evidence: { target: dirSnapRef, path: 'wiki/starlight/src' } },
        ],
        edges: [
          { kind: 'code.contains', from: dirParentEntity, to: dirEntity, values: {}, evidence: { target: dirSnapRef, path: 'wiki/starlight/src' } },
          { kind: 'code.blob-about', from: dirSnapRef, to: dirEntity, values: {} },
        ],
        end: { state: 'complete' },
      },
      {
        vertices: [
          { ...dirParentEntity, values: { path: 'wiki' }, evidence: { target: invOldRef } },
          { ...dirEntity, values: { path: 'wiki/starlight/src' }, evidence: { target: invOldRef } },
        ],
        edges: [
          { kind: 'code.contains', from: dirParentEntity, to: dirEntity, values: {} , evidence: { target: invOldRef } },
        ],
        withdrawnEvidenceTargets: withdrawn,
      },
      { repository: 'repo', commit: 'c2', parent: repoEntity },
      undefined,
      new Set(['code.blob']),
    );
    expect(dirWrites.filter(w => w.operation === 'update' && w.vertex?.kind === 'code.directory')).toHaveLength(2);
    expect(dirWrites.filter(w => w.operation === 'update' && w.edge?.kind === 'code.contains')).toHaveLength(1);

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.blob', key: { digest: dirSnapDigest }, values: { content: dirSnapBody }, ...prod },
          { kind: 'code.directory', key: dirParentKey, keyEdges: { repository: repoEntity }, values: { path: 'wiki' }, evidence: [{ target: dirSnapRef, locator: { path: 'wiki' } }], ...prod },
          { kind: 'code.directory', key: dirKey, keyEdges: { repository: repoEntity }, values: { path: 'wiki/starlight/src' }, evidence: [{ target: dirSnapRef, locator: { path: 'wiki/starlight/src' } }], ...prod },
        ],
        edges: [
          { kind: 'code.contains', from: dirParentEntity, to: dirEntity, values: {}, evidence: [{ target: dirSnapRef, locator: { path: 'wiki/starlight/src' } }], ...prod },
          { kind: 'code.blob-about', from: dirSnapRef, to: dirEntity, values: {}, ...prod },
          { kind: 'code.blob-about', from: dirSnapRef, to: dirParentEntity, values: {}, ...prod },
        ],
        removals: [],
      });
    });

    // 5. vanishedCurrentEvidence suppresses invOld on the re-evidenced directory & code.contains, while preserving the unreplaced idea finding!
    const findings = await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true });
    expect(findings.rows.filter(r => r.kind === 'code.directory' || r.kind === 'code.contains')).toEqual([]);
    expect(findings.rows.some(r => r.kind === 'idea' && r.key['identifier'] === 'stale-other')).toBe(true);
  } finally {
    await owner.close();
  }
}, 30_000);


test('identical sibling directories, file mode changes, shared blob path losses, and directory pass snapshot filtering', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4529-f23-'));
  const repo = join(root, 'repo');
  const env = gitEnv(SAMPLE_IDENTITY);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (msg: string) => {
    execFileSync('git', ['-C', repo, 'add', '-A'], { env });
    execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env });
    return git(repo, 'rev-parse', 'HEAD');
  };

  mkdirSync(join(repo, 'copyA/same'), { recursive: true });
  mkdirSync(join(repo, 'copyB/same'), { recursive: true });
  mkdirSync(join(repo, 'bin'), { recursive: true });
  writeFileSync(join(repo, 'copyA/same/item.ts'), 'export const same = 1;\n');
  writeFileSync(join(repo, 'copyB/same/item.ts'), 'export const same = 1;\n');
  writeFileSync(join(repo, 'bin/run.sh'), '#!/bin/sh\necho ok\n');
  // Non-text binary file so code.directory must NOT build row snapshots for files (Finding 3).
  writeFileSync(join(repo, 'bin/data.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
  const c1 = commit('c1');

  // Rotate copyA and flip mode 100644 -> 100755 on bin/run.sh without changing its bytes.
  writeFileSync(join(repo, 'copyA/same/item.ts'), 'export const same = 2;\n');
  chmodSync(join(repo, 'bin/run.sh'), 0o755);
  const c2 = commit('c2');

  const unused = async (): Promise<never> => { throw new Error('unexpected host call'); };
  const dummyCtx = { signal: new AbortController().signal, progress: () => {}, heartbeat: () => {}, facts: { apply: unused }, reconcile: unused, agent: unused, read: unused, graph: { ownFacts: unused, files: unused, value: unused, removedEnds: unused, unevidenced: unused } };
  const dirInputs = {
    edgeOutputs: [
      { kind: 'code.blob-about', from: 'code.blob', to: 'code.directory' },
      { kind: 'code.contains', from: 'code.directory', to: 'code.directory' },
      { kind: 'code.contains', from: 'code.repository', to: 'code.directory' },
      { kind: 'code.directory-repository', from: 'code.directory', to: 'code.repository' },
    ],
    contract: { vertices: diskContract.outputs.vertices, edges: diskContract.outputs.edges },
  };

  const prevGitTool = process.env['MADARCH_TOOL_GIT'];
  process.env['MADARCH_TOOL_GIT'] = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  let d1: UnitResult, d2: UnitResult;
  try {
    d1 = await diskExtract({ unitId: 'd1', kind: 'code.directory', key: {}, inputs: { ...dirInputs, repositories: [{ repository: 'repo', url: repo, root: repo, commit: c1, shallow: false }] } }, dummyCtx);
    d2 = await diskExtract({ unitId: 'd2', kind: 'code.directory', key: {}, inputs: { ...dirInputs, repositories: [{ repository: 'repo', url: repo, root: repo, commit: c2, shallow: false }] } }, dummyCtx);
  } finally {
    if (prevGitTool === undefined) delete process.env['MADARCH_TOOL_GIT'];
    else process.env['MADARCH_TOOL_GIT'] = prevGitTool;
  }

  const dirDigestOf = (res: UnitResult, path: string) =>
    res.vertices?.find(v => v.kind === 'code.directory' && v.key['path'] === path)?.evidence?.target.key['digest'];
  // Distinct folders with identical filenames & contents get distinct digests.
  expect(dirDigestOf(d1, 'copyA/same')).toBeDefined();
  expect(dirDigestOf(d1, 'copyB/same')).toBeDefined();
  expect(dirDigestOf(d1, 'copyA/same')).not.toBe(dirDigestOf(d1, 'copyB/same'));
  expect(dirDigestOf(d1, 'copyA')).not.toBe(dirDigestOf(d1, 'copyB'));
  // Changing file mode (100644 -> 100755) rotates bin's Merkle digest.
  expect(dirDigestOf(d1, 'bin')).not.toBe(dirDigestOf(d2, 'bin'));
  // Finding 3: code.directory emits only directory snapshots (no file row blobs on disk.extract(code.directory)).
  const emittedBlobs = (d1.vertices ?? []).filter(v => v.kind === 'code.blob');
  const dirCount = (d1.vertices ?? []).filter(v => v.kind === 'code.directory').length;
  expect(emittedBlobs).toHaveLength(dirCount);
  expect((d1.edges ?? []).filter(e => e.kind === 'code.blob-about' && e.to.kind === 'code.file')).toHaveLength(0);

  // Finding 2 (graph support): two files sharing one code.blob keep path-specific support evaluation.
  const owner = await createTestDatabaseOwner({ graphContract });
  try {
    const prod = { producer: 'disk', producerVersion: '1' };
    const sharedText = 'export const shared = true;\n';
    const sharedDigest = sha256Hex(Buffer.from(sharedText));
    const sharedRef = { kind: 'code.blob', key: { digest: sharedDigest } };
    const replacementText = 'export const shared = false;\n';
    const replacementDigest = sha256Hex(Buffer.from(replacementText));
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'repo' }, values: { name: 'repo' }, ...prod },
          { kind: 'code.commit', key: { hash: 'c1-shared' }, values: { hash: 'c1-shared' }, ...prod },
          { kind: 'code.blob', key: { digest: sharedDigest }, values: { content: sharedText }, ...prod },
          { kind: 'code.blob', key: { digest: replacementDigest }, values: { content: replacementText }, ...prod },
          { kind: 'code.file', key: { path: 'copyA/same/item.ts' }, values: { blob: 'b1', mode: '100644', form: 'text', bytes: 20 }, ...prod },
          { kind: 'code.file', key: { path: 'copyB/same/item.ts' }, values: { blob: 'b1', mode: '100644', form: 'text', bytes: 20 }, ...prod },
          { kind: 'idea', key: { identifier: 'from-a' }, values: { title: 'From A' }, evidence: [{ target: sharedRef, locator: { path: 'copyA/same/item.ts' } }], ...prod },
          { kind: 'idea', key: { identifier: 'from-b' }, values: { title: 'From B' }, evidence: [{ target: sharedRef, locator: { path: 'copyB/same/item.ts' } }], ...prod },
        ],
        edges: [
          { kind: 'code.repository-as-is', from: { kind: 'code.repository', key: { name: 'repo' } }, to: { kind: 'code.commit', key: { hash: 'c1-shared' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: sharedRef, to: { kind: 'code.file', key: { path: 'copyA/same/item.ts' } }, values: {}, ...prod },
          { kind: 'code.blob-about', from: sharedRef, to: { kind: 'code.file', key: { path: 'copyB/same/item.ts' } }, values: {}, ...prod },
        ],
        removals: [],
      });
    });

    // Retire copyA's code.blob-about while copyB's stays active on the same shared code.blob.
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graphContract);
      await publishGraphDrafts(tx, graphContract, {
        vertices: [],
        edges: [{ kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: replacementDigest } }, to: { kind: 'code.file', key: { path: 'copyA/same/item.ts' } }, values: {}, ...prod }],
        edgeRemovals: [{ kind: 'code.blob-about', from: sharedRef, to: { kind: 'code.file', key: { path: 'copyA/same/item.ts' } }, ...prod }],
        removals: [],
      });
    });

    const findings = await vanishedCurrentEvidence(owner, graphContract, { manifest, allFindings: true });
    expect(findings.rows.some(r => r.kind === 'idea' && r.key['identifier'] === 'from-a' && r.applicability === 'stale')).toBe(true);
    expect(findings.rows.some(r => r.kind === 'idea' && r.key['identifier'] === 'from-b')).toBe(false);
  } finally {
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
