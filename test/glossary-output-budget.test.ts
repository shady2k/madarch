import { createTestDatabaseOwner } from './test-database.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { readPublishedManifest } from '../src/graph/manifest-publication.js';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import glossary from '../plugins/glossary/contract.json';
import { USAGE_OUTPUT_BYTES } from '../plugins/glossary/main.js';
import { canonicalJson } from '../src/model/canonical.js';
import { byCodePoint } from '../src/model/order.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { closureOf } from '../src/plugin/closure.js';
import { closeFileTextSessions } from '../src/plugin/file-reads.js';
import { PluginHost } from '../src/plugin/host.js';
import { DEFAULT_HOST_LIMITS } from '../src/plugin/host-limits.js';
import type { PluginEdgeRange, PluginEdgeResult, PluginUnitRequest } from '../src/plugin/protocol.js';
import { createRunRepositoryInputs } from '../src/plugin/repository-input.js';
import { edgeInPartitionRange } from '../src/plugin/results.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';

const parent = cgroupParent();
const sandboxProblem = checkCgroupDelegation(parent)?.message ?? (await sandboxSetupProblem({ cgroupParent: parent }))?.message;
if (sandboxProblem !== undefined && process.env['MADARCH_SANDBOX_REQUIRED'] === '1') throw new Error(sandboxProblem);
const confinedTest = test.skipIf(sandboxProblem !== undefined);
const pluginFolder = join(import.meta.dir, '../plugins/glossary');
const definition = '- **Graph** — A model.\n';
const evidenceDigest = createHash('sha256').update(definition).digest('hex');
const graphFile = (path: string) => ({
  kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'fixture' } } },
});

function gitFixture(product: string, texts: ReadonlyMap<string, string>) {
  const root = join(product, 'repos', 'fixture');
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  for (const [path, text] of texts) writeFileSync(join(root, path), text);
  git('add', '--all');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Dense glossary usages');
  const blobs = new Map([...texts.keys()].map(path => [path, git('rev-parse', `HEAD:${path}`)]));
  const commit = git('rev-parse', 'HEAD');
  const gitPlugin = join(product, 'plugins', 'git');
  mkdirSync(join(product, 'madarch'), { recursive: true });
  cpSync(join(import.meta.dir, '../plugins/git'), gitPlugin, { recursive: true });
  writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: fixture\nname: fixture\nrepos:\n  - name: fixture\n    linked: true\n');
  writeFolderManifest(product, 'kinds:\n  note: { source: document, terms: ["docs/*.md"] }\n');
  const productGit = (...args: string[]) => execFileSync('git', args, { cwd: product, encoding: 'utf8' });
  productGit('init', '--quiet', '--initial-branch=main');
  productGit('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'Create product');
  writeFileSync(join(product, 'madarch', 'plugins.lock'), `plugins:\n  - { id: git, version: 1.0.0, closure: ${closureOf(gitPlugin).hash}, path: plugins/git }\n`);
  return { blobs, pin: { id: 'fixture', root, commit, form: 'code' as const } };
}

confinedTest.each([
  { files: 32, lines: 500 },
  { files: 1, lines: 16_000 },
])('glossary publishes every dense usage with bounded host output ($files files)', async ({ files, lines }) => {
  const usage = 'Graph and Graph\n'.repeat(lines);
  const paths = Array.from({ length: files }, (_, index) => `source-${String(index).padStart(2, '0')}.md`);
  const texts = new Map([['glossary.md', definition], ...paths.map(path => [path, usage] as const)]);
  const work = mkdtempSync(join(tmpdir(), 'madarch-glossary-budget-'));
  const { blobs, pin } = gitFixture(work, texts);
  const owner = await createTestDatabaseOwner();
  const publishedBlobManifest = await (async () => {
    try {
      await publishFixtureCatalogue(owner, work);
      return await readPublishedManifest(owner);
    } finally { await owner.close(); }
  })();
  const inputs = createRunRepositoryInputs();
  const closure = closureOf(pluginFolder);
  const accepted: PluginEdgeResult[] = [];
  const prior = files !== 1 ? [] : Array.from({ length: lines }, (_, index) => ({
    kind: 'doc.term-usage',
    from: { kind: 'doc.term', key: { name: 'Graph' } },
    to: graphFile(paths[0]!),
    discriminator: String(index + 1),
    values: { line_start: index + 1, line_end: index + 1, count: 1 },
  }));
  let loadedRevisions = 0;
  const makeHost = (selected?: readonly Record<string, unknown>[], range?: PluginEdgeRange) => new PluginHost({
    pluginFolder, closure, repository: work, workRoot: work, trust: 'production', releaseHashes: [closure.hash], cgroupParent: parent,
    publishedBlobManifest,
    pinnedBlobRepository: async () => (await inputs.prepare([pin], work)).filesystemInputs[0]!.folder,
    graph: {
      files: async (pattern, _snapshot, selected) => (pattern === '**/*' ? [...texts.keys()] : ['glossary.md'])
        .filter(path => selected === undefined || selected.includes(path)).map(graphFile),
      value: async (_kind, key, field) => {
        const path = String(key['path']);
        return field === 'bytes' ? Buffer.byteLength(texts.get(path)!) : blobs.get(path);
      },
      ownFacts: async () => {
        const edges = selected?.some(key => key['path'] === paths[0])
          ? prior.filter(edge => range === undefined || edgeInPartitionRange(range, edge))
          : [];
        loadedRevisions += edges.length;
        return { vertices: [], edges, coverage: { edges: ['doc.term-usage'] },
          revisions: edges.map(({ kind, from, to, discriminator }) => ({
            subject: { sort: 'edge' as const, kind, from, to, discriminator }, recordedSequence: discriminator,
          })),
        };
      },
    },
    operations: { async apply(_unitId, _key, operation, preconditions) {
      if (selected !== undefined && prior.length > 0) {
        expect(preconditions?.length).toBe(operation.edges?.length);
        expect(preconditions?.every(condition => condition.subject.sort === 'edge'
          && condition.recordedSequence === condition.subject.discriminator)).toBe(true);
      }
      accepted.push(...(operation.edges ?? []));
      return operation.edges?.length ?? 0;
    } },
  });
  const unit = { unitId: 'usage', kind: 'code.file', key: {}, inputs: { contract: glossary.outputs } };
  try {
    const control = await makeHost().open();
    let keys: readonly { path: string }[];
    try {
      const initial = await control.planOutput(unit);
      expect(initial.refine).toBe(true);
      expect(initial.partitions).toHaveLength(1);
      keys = initial.partitions[0]!.keys.map(key => ({ path: String(key['path']) }));
      const unsplit = await control.runUnit({ ...unit, inputs: { ...unit.inputs, keys } });
      expect(unsplit.state === 'not-extracted' && unsplit.cause.code).toBe('unit-output-too-large');
      expect(unsplit.bytes).toBeGreaterThan(DEFAULT_HOST_LIMITS.maxUnitOutputBytes);
    } finally {
      await control.close();
    }
    accepted.length = 0;
    let leaves = 0;
    let ranged = false;
    const runPartition = async (request: PluginUnitRequest, selected: readonly Record<string, unknown>[], range?: PluginEdgeRange) => {
      const session = await makeHost(selected, range).open();
      let refinements: readonly { readonly keys: readonly Record<string, unknown>[]; readonly edgeRange?: PluginEdgeRange }[];
      try {
        const before = accepted.length;
        refinements = (await session.planOutput(request)).partitions;
        expect(accepted).toHaveLength(before);
        if (refinements.length === 0) {
          const outcome = await session.runUnit(request);
          expect(outcome.state).toBe('extracted');
          expect(outcome.bytes).toBeLessThanOrEqual(USAGE_OUTPUT_BYTES);
          leaves += 1;
        }
      } finally {
        await session.close();
      }
      for (const [index, child] of refinements.entries()) {
        ranged ||= child.edgeRange !== undefined;
        await runPartition({ ...request, unitId: `${request.unitId}#${index}`,
          inputs: { ...unit.inputs, keys: child.keys, partitionEdgeRange: child.edgeRange } }, child.keys, child.edgeRange);
      }
    };
    await runPartition({ ...unit, inputs: { ...unit.inputs, keys } }, keys);
    expect(leaves).toBeGreaterThan(1);
    expect(ranged).toBe(files === 1);
    if (files === 1) expect(loadedRevisions).toBeGreaterThanOrEqual(lines);
    expect(accepted).toHaveLength(files * lines);
    const actual = accepted.map(edge => canonicalJson([edge.to.key['path'], Number(edge.discriminator), edge.values?.['count'], edge.evidence?.digest]));
    const expected = paths.flatMap(path => Array.from({ length: lines }, (_, index) => canonicalJson([path, index + 1, 2, evidenceDigest])));
    expect(actual.sort(byCodePoint)).toEqual(expected.sort(byCodePoint));
  } finally {
    await closeFileTextSessions();
    await inputs.close();
    rmSync(work, { recursive: true, force: true });
  }
});
