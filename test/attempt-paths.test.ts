import { attemptOutput } from '../src/plugin/agent-sandbox.js';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { attemptPaths } from '../src/fill/attempt-paths.js';
import { attemptReadContext } from '../src/fill/attempt-read-context.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { createGitSnapshotSource, type RepositoryPin } from '../src/plugin/repository-snapshot.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

function git(folder: string, ...args: string[]): string {
  return execFileSync('git', ['-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' }).trim();
}

test('a path grant stays pinned after the checkout moves and excludes other paths and object types', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-path-grant-'));
  function repository(id: string): RepositoryPin {
    const folder = join(root, id);
    mkdirSync(join(folder, 'docs'), { recursive: true });
    mkdirSync(join(folder, 'private'));
    writeFileSync(join(folder, 'docs', 'one.txt'), `pinned ${id}\n`);
    writeFileSync(join(folder, 'private', 'two.txt'), 'pinned private\n');
    symlinkSync('../private/two.txt', join(folder, 'docs', 'link'));
    git(folder, 'init', '-q', '-b', 'main');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', 'Add source');
    const first = git(folder, 'rev-parse', 'HEAD');
    git(folder, 'update-index', '--add', '--cacheinfo', `160000,${first},docs/submodule`);
    git(folder, 'commit', '-qm', 'Add submodule entry');
    const commit = git(folder, 'rev-parse', 'HEAD');
    writeFileSync(join(folder, 'docs', 'one.txt'), 'new committed text\n');
    git(folder, 'add', 'docs/one.txt');
    git(folder, 'commit', '-qm', 'Replace text');
    writeFileSync(join(folder, 'docs', 'one.txt'), 'dirty text\n');
    return { id, root: folder, form: 'code', commit };
  }
  try {
    const pins = [repository('app'), repository('library')];
    const citations: string[] = [];
    const reads = attemptPaths({
      identity: { own: '', linked: pins.map(pin => pin.id) },
      snapshots: createGitSnapshotSource(pins), exclusions: [],
      readText: async () => undefined, readPinnedText: async () => undefined,
    }, path => path.startsWith('docs/'), async (file, _range, forSubmission) => {
      if (forSubmission) citations.push(file.path);
      return undefined;
    });
    expect(await reads.ls(undefined, undefined)).toMatchObject({ text: 'app/\nlibrary/\n' });
    expect(await reads.ls('app/docs', 'txt')).toMatchObject({ text: 'app/docs/one.txt\n' });
    expect(await reads.grep('pinned', undefined, undefined)).toMatchObject({
      text: '==> app/docs/one.txt <==\napp/docs/one.txt:1:pinned app\n==> library/docs/one.txt <==\nlibrary/docs/one.txt:1:pinned library\n',
    });
    expect(await reads.cat(['library/docs/one.txt:1-1', 'app/docs/one.txt'])).toMatchObject({
      text: '==> library/docs/one.txt <==\n1: pinned library\n==> app/docs/one.txt <==\n1: pinned app\n',
    });
    for (const path of ['app/private/two.txt', 'app/docs/link', 'app/docs/submodule/file', 'docs/one.txt', 'app/../private/two.txt']) {
      await expect(reads.cat([path])).rejects.toThrow();
      await expect(reads.ls(path, undefined)).rejects.toThrow();
    }
    for (const repo of ['app', 'library', 'app', 'library']) {
      await expect(reads.evidence({ path: `${repo}/docs/one.txt`, lineStart: 1, lineEnd: 1, quote: `pinned ${repo}` }))
        .rejects.toThrow('no usable graph evidence');
    }
    expect(citations).toEqual(['app/docs/one.txt', 'library/docs/one.txt']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('show applies the repository grant before the limit and lists each pinned directory level', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-show-grant-'));
  try {
    mkdirSync(join(root, 'madarch'));
    writeFolderManifest(root, `value-types:
  path:
    storage: text
    schema:
      $schema: https://json-schema.org/draft/2020-12/schema
      $id: urn:fixture:path
      type: string
kinds:
  sample.repository:
    source: graph
    key: [name]
    fields: [{ name: name, type: text, producers: [fixture] }]
  sample.directory:
    source: graph
    key: [path]
    fields: [{ name: path, type: path, producers: [fixture] }]
  sample.section:
    source: graph
    key: [path]
    key-edges: [{ role: repository, edge: sample.section-owner, side: from }]
    fields: [{ name: path, type: path, producers: [fixture] }]
semantic-bindings:
  directory: { kind: sample.directory, fields: {} }
  repository: { kind: sample.repository, fields: { name: name } }
edges:
  - name: sample.section-owner
    from: [sample.section]
    to: [sample.repository]
    on-parent-delete: restrict
    cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }
    labels: { en: { out: repository, in: sections }, ru: { out: репозиторий, in: разделы } }
`);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', 'madarch');
    git(root, 'commit', '-qm', 'Declare fixture catalogue');
    const validated = validateProductManifests(root);
    if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
    const contract = withManifestContract(graphContractOf(validated.value.manifest));
    const owner = await createTestDatabaseOwner({ graphContract: contract });
    try {
      await publishValidatedManifests(owner, validated.value, contract);
      const producer = { producer: 'fixture', producerVersion: '1' };
      const repository = (name: string) => ({ kind: 'sample.repository', key: { name } });
      const numbered = (prefix: string) => Array.from({ length: 22 }, (_, index) => `${prefix}-${String(index).padStart(2, '0')}`);
      const visible = numbered('visible');
      await owner.transaction('write', tx => publishGraphDrafts(tx, contract, {
        vertices: [
          ...['app', 'library', 'ungranted'].map(name => ({ ...repository(name), ...producer })),
          ...numbered('hidden').map(path => ({
            kind: 'sample.section', key: { path }, keyEdges: { repository: repository('ungranted') }, ...producer,
          })),
          ...visible.map(path => ({
            kind: 'sample.section', key: { path }, keyEdges: { repository: repository('app') }, ...producer,
          })),
        ],
        removals: [],
      }));

      const pins: RepositoryPin[] = [];
      for (const [id, paths] of [
        ['app', ['README.md', 'src/orders/details/deep/source.txt', 'private/internal.txt']],
        ['library', ['guides/reference/topic.txt']],
      ] as const) {
        const folder = join(root, id);
        mkdirSync(folder);
        for (const path of paths) {
          const file = join(folder, path);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, 'pinned source\n');
        }
        git(folder, 'init', '-q', '-b', 'main');
        git(folder, 'add', '.');
        git(folder, 'commit', '-qm', 'Pin source');
        pins.push({ id, root: folder, form: 'code', commit: git(folder, 'rev-parse', 'HEAD') });
      }
      const reads = attemptReadContext({
        owner, folder: root, reads: {
          identity: { own: '', linked: pins.map(pin => pin.id) },
          snapshots: createGitSnapshotSource(pins), exclusions: [],
          readText: async () => undefined, readPinnedText: async () => undefined,
        },
      }, path => !path.startsWith('private/'));
      expect((await reads.show('sample.directory'))?.text.trimEnd().split('\n')).toEqual([
        'sample.directory', 'app/src', 'app/src/orders', 'app/src/orders/details', 'app/src/orders/details/deep',
        'library/guides', 'library/guides/reference',
      ]);
      expect((await reads.show('sample.section'))?.text.trimEnd().split('\n')).toEqual([
        'sample.section', ...visible.slice(0, 20), '[more entries available]',
      ]);
    } finally { await owner.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('output is collected once and stays private to its attempt', () => {
  const first = mkdtempSync(join(tmpdir(), 'madarch-output-first-'));
  const second = mkdtempSync(join(tmpdir(), 'madarch-output-next-'));
  try {
    const collect = attemptOutput(first);
    writeFileSync(join(first, 'out/facts.jsonl'), '{"key":{"name":"one"}}');
    expect(collect().toString()).toBe('{"key":{"name":"one"}}');
    expect(collect).toThrow('already collected');
    expect(attemptOutput(second)()).toEqual(Buffer.alloc(0));
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test('collection refuses a symlink in the output area', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-output-link-'));
  try {
    const collect = attemptOutput(root);
    writeFileSync(join(root, 'outside'), 'This must never enter the attempt.');
    symlinkSync('../outside', join(root, 'out/facts.jsonl'));
    expect(collect).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
