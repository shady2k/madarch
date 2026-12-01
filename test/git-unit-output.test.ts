import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extract as gitExtract } from '../plugins/git/main.js';
import { partitioned } from '../plugins/git/partition.js';
import gitContract from '../plugins/git/contract.json';
import { gitHistoryGapFixture } from './git-history-gap-fixture.js';

type Context = Parameters<typeof gitExtract>[1];
type Unit = Parameters<typeof gitExtract>[0];

const ROOT = mkdtempSync(join(tmpdir(), 'madarch-git-unit-output-'));
const REPOSITORY = join(ROOT, 'repo');
const priorGit = process.env['MADARCH_TOOL_GIT'];
let first = '', second = '';

function git(folder: string, ...args: string[]): string {
  return execFileSync('git', ['-C', folder, ...args]).toString('utf8').trim();
}

function commit(author: string, email: string, date: string, message: string): string {
  git(REPOSITORY, 'add', '-A');
  execFileSync('git', ['-C', REPOSITORY, '-c', 'commit.gpgsign=false', '-c', `user.name=${author}`, '-c', `user.email=${email}`, 'commit', '-qm', message], {
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  return git(REPOSITORY, 'rev-parse', 'HEAD');
}

beforeAll(() => {
  const executable = Bun.which('git');
  if (executable === null) throw new Error('git is required');
  process.env['MADARCH_TOOL_GIT'] = executable;
  mkdirSync(REPOSITORY);
  git(REPOSITORY, 'init', '-q', '-b', 'main');
  writeFileSync(join(REPOSITORY, 'kept.txt'), 'one\n');
  writeFileSync(join(REPOSITORY, 'gone.txt'), 'gone\n');
  first = commit('Author One', 'author.one@example.test', '2026-01-01T00:00:00Z', 'add two');
  writeFileSync(join(REPOSITORY, 'kept.txt'), 'two\n');
  rmSync(join(REPOSITORY, 'gone.txt'));
  second = commit('Author Two', 'author.two@example.test', '2026-01-02T00:00:00Z', 'delete and change');
});

afterAll(() => {
  if (priorGit === undefined) delete process.env['MADARCH_TOOL_GIT'];
  else process.env['MADARCH_TOOL_GIT'] = priorGit;
  rmSync(ROOT, { recursive: true, force: true });
});

const pin = (root = REPOSITORY, repository = 'fixture', commitAt = second) => ({ repository, root, commit: commitAt });
const context = (files: readonly string[]): Context => ({
  signal: new AbortController().signal,
  progress() {},
  graph: {
    files: async () => files.map(path => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'fixture' } } } })),
    value: async () => 'file://fixture',
  },
} as unknown as Context);
const unit = (kind: string, edgeOutputs: readonly { kind: string; from: string; to: string }[], repository = pin()): Unit => ({
  unitId: kind, kind, key: {},
  inputs: { repositories: [repository], edgeOutputs, contract: gitContract.outputs },
});
const fileEdges = [
  { kind: 'code.file-added-in', from: 'code.file', to: 'code.commit' },
  { kind: 'code.file-removed-in', from: 'code.file', to: 'code.commit' },
];

test('git projects requested fields and edge endpoint pairs in each output unit', async () => {
  const fixture = context(['kept.txt']);
  const picked = (kind: string, names: readonly string[], edges: readonly { kind: string; from: string; to: string }[]) => {
    const held = unit(kind, edges);
    return { ...held, inputs: { ...held.inputs as object, contract: { vertices: [{ kind, fields: names.map(name => ({ name })) }] } } };
  };
  const file = await gitExtract(picked('code.file', ['commit_count'], [
    { kind: 'code.file-added-in', from: 'code.file', to: 'code.commit' },
    { kind: 'code.file-removed-in', from: 'code.commit', to: 'code.file' },
  ]), fixture);
  expect(file.vertices?.map(vertex => [vertex.kind, vertex.key, vertex.values])).toEqual([
    ['code.commit', { hash: second }, undefined],
    ['code.file', { path: 'kept.txt' }, { commit_count: 2 }],
    ['code.file', { path: 'gone.txt' }, { commit_count: 2 }],
  ]);
  expect(file.edges?.map(edge => [edge.kind, edge.from.key['path'], edge.to.key['hash']])).toEqual([
    ['code.file-added-in', 'kept.txt', first],
    ['code.file-added-in', 'gone.txt', first],
  ]);

  const withoutTree = { ...fixture, graph: { ...fixture.graph, files: async () => { throw new Error('unexpected file scan'); } } };
  const repository = await gitExtract(picked('code.repository', ['history_shallow'], [
    { kind: 'code.history', from: 'code.repository', to: 'code.commit' },
  ]), withoutTree);
  expect(repository.vertices?.map(vertex => [vertex.kind, vertex.key, vertex.values])).toEqual([
    ['code.commit', { hash: second }, undefined],
    ['code.repository', { name: 'fixture' }, { history_shallow: false }],
  ]);
  expect(repository.edges).toEqual([]);

  const commits = await gitExtract(picked('code.commit', ['subject'], [
    { kind: 'code.touched', from: 'code.commit', to: 'code.file' },
    { kind: 'code.parent', from: 'code.file', to: 'code.commit' },
  ]), withoutTree);
  expect(commits.vertices?.map(vertex => [vertex.key['hash'], vertex.values])).toEqual([
    [second, { subject: 'delete and change' }],
    [first, { subject: 'add two' }],
  ]);
  expect(commits.edges?.map(edge => [edge.kind, edge.from.key['hash'], edge.to.key['path'], edge.values])).toEqual([
    ['code.touched', second, 'gone.txt', { change: 'deleted', added: 0, removed: 1 }],
    ['code.touched', second, 'kept.txt', { change: 'modified', added: 1, removed: 1 }],
    ['code.touched', first, 'gone.txt', { change: 'added', added: 1, removed: 0 }],
    ['code.touched', first, 'kept.txt', { change: 'added', added: 1, removed: 0 }],
  ]);

  const author = await gitExtract(picked('code.author', [], [
    { kind: 'code.authored', from: 'code.author', to: 'code.commit' },
  ]), withoutTree);
  expect(author.vertices?.map(vertex => [vertex.kind, vertex.key])).toEqual([
    ['code.commit', { hash: second }],
    ['code.author', { name: 'Author Two', email: 'author.two@example.test' }],
    ['code.author', { name: 'Author One', email: 'author.one@example.test' }],
  ]);
  expect(author.edges?.map(edge => [edge.kind, edge.from.key['name'], edge.to.key['hash']])).toEqual([
    ['code.authored', 'Author Two', second],
    ['code.authored', 'Author One', first],
  ]);
});

test('long histories yield during file extraction and keep one support vertex per pinned commit', async () => {
  const folder = join(ROOT, 'large-history');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  const count = 3072;
  const stream = Array.from({ length: count }, (_, index) => {
    const content = `line ${index}\n`;
    return `commit refs/heads/main\nmark :${index + 1}\ncommitter History <history@example.test> ${1767225600 + index} +0000\ndata 4\nstep\n`
      + (index === 0 ? '' : `from :${index}\n`)
      + `M 100644 inline tracked.txt\ndata ${Buffer.byteLength(content)}\n${content}\n`;
  }).join('');
  execFileSync('git', ['-C', folder, 'fast-import', '--quiet'], { input: stream });
  const tip = git(folder, 'rev-parse', 'main');
  const held = unit('code.file', fileEdges, pin(folder, 'large', tip));
  const repositories = [pin(folder, 'large', tip), pin(folder, 'same-tip', tip)];
  let yielded = false;
  const progress: number[] = [];
  const answer = await gitExtract({ ...held, inputs: { ...held.inputs as object, repositories } }, {
    ...context([]),
    progress(done, _total, note) {
      if (note !== 'large: counting file changes') return;
      progress.push(done);
      if (done === 0) setImmediate(() => { yielded = true; });
      else expect(yielded).toBe(true);
    },
  });
  expect(progress).toEqual(Array.from({ length: count / 256 }, (_, index) => index * 256));
  expect(answer.vertices?.filter(vertex => vertex.kind === 'code.commit')).toEqual([{ kind: 'code.commit', key: { hash: tip } }]);
  expect(answer.vertices?.filter(vertex => vertex.kind === 'code.file').map(vertex => vertex.values?.['commit_count'])).toEqual([count, count]);
});

test('file partitions keep both names of a rename together across a byte boundary', async () => {
  const file = (path: string) => ({
    kind: 'code.file', key: { path },
    keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'fixture' } } },
  });
  const firstName = file('a-old.txt');
  const lastName = file('z-new.txt');
  const otherFiles = Array.from({ length: 1600 }, (_, index) => file(`middle/${index}-${'x'.repeat(200)}.txt`));
  const rename = { kind: 'code.renamed-from', from: lastName, to: firstName, discriminator: second };
  const plugin = partitioned(async () => ({
    vertices: [firstName, ...otherFiles, lastName],
    edges: [rename],
    end: { state: 'complete' },
  }));
  const held = unit('code.file', [{ kind: rename.kind, from: 'code.file', to: 'code.file' }]);
  const fixture = context([]);
  const plan = await plugin.planOutput(held, fixture);
  expect(plan.partitions.length).toBeGreaterThan(1);
  expect(plan.partitions.flatMap(part => part.keys)).toHaveLength(otherFiles.length + 2);
  const names = plan.partitions.find(part => part.keys.some(key => key['path'] === firstName.key.path))!;
  expect(names.keys).toContainEqual(lastName.key);
  const selected = await plugin.extract({ ...held, inputs: { ...held.inputs as object, keys: names.keys } }, fixture);
  expect(selected.edges).toEqual([rename]);
  expect(selected.vertices).toContainEqual(firstName);
  expect(selected.vertices).toContainEqual(lastName);
});


test('a planned commit leaf retains its full walk position and parent support', async () => {
  const fixture = context(['kept.txt']);
  const held = unit('code.commit', [
    { kind: 'code.history', from: 'code.repository', to: 'code.commit' },
    { kind: 'code.parent', from: 'code.commit', to: 'code.commit' },
    { kind: 'code.touched', from: 'code.commit', to: 'code.file' },
    ...fileEdges,
  ]);
  const plugin = partitioned(gitExtract);
  const plan = await plugin.planOutput(held, fixture);
  const walks = plan.partitions.flatMap(partition => partition.data?.walks ?? []);
  const periods = plan.partitions.flatMap(partition => partition.data?.periods ?? []);
  expect(walks).toContainEqual(['fixture', first, 1]);
  expect(walks).toContainEqual(['fixture', second, 0]);
  const leaf = async (hash: string) => await plugin.extract({ ...held, inputs: {
    ...held.inputs as object, keys: [{ hash }], partitionData: {
      walks: walks.filter(walk => walk[1] === hash), periods: periods.filter(period => period[3] === hash),
    },
  } }, { ...fixture, graph: { ...fixture.graph, files: async () => { throw new Error('unexpected historical file scan'); } } });
  const older = await leaf(first);
  expect(older.edges?.filter(edge => edge.kind === 'code.history').map(edge => edge.values)).toEqual([{ walk: 1 }]);
  expect(older.edges?.filter(edge => edge.kind === 'code.touched').map(edge => edge.values)).toEqual([
    { change: 'added', added: 1, removed: 0 }, { change: 'added', added: 1, removed: 0 },
  ]);
  const newer = await leaf(second);
  expect(newer.vertices?.map(vertex => vertex.key['hash'])).toContain(first);
  expect(newer.edges?.filter(edge => edge.kind === 'code.parent').map(edge => edge.to.key['hash'])).toEqual([first]);
  expect(newer.edges?.filter(edge => edge.kind === 'code.file-removed-in').map(edge => edge.from.key['path'])).toEqual(['gone.txt']);
  expect(newer.edges?.every(edge => (edge.from.kind === 'code.commit' ? edge.from : edge.to).key['hash'] === second)).toBe(true);
});


test('a literal file leaf preserves rename pairs, periods and first-parent merge changes', async () => {
  const folder = join(ROOT, 'merge-history');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  const commitHere = (subject: string): void => {
    git(folder, 'add', '-A');
    git(folder, '-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', subject);
  };
  writeFileSync(join(folder, 'old[*].txt'), 'first\nsecond\n');
  commitHere('Add file');
  git(folder, 'checkout', '-qb', 'side');
  git(folder, 'mv', 'old[*].txt', 'new[?].txt');
  commitHere('Rename file');
  git(folder, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'elsewhere.txt'), 'other branch\n');
  commitHere('Add unrelated file');
  git(folder, '-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'merge', '--no-ff', '-qm', 'Merge rename', 'side');
  const tip = git(folder, 'rev-parse', 'HEAD');
  const selected = ['old[*].txt', 'new[?].txt'];
  const held = unit('code.file', [
    ...fileEdges, { kind: 'code.renamed-from', from: 'code.file', to: 'code.file' },
  ], pin(folder, 'fixture', tip));
  const fixture = context(['new[?].txt', 'elsewhere.txt']);
  const full = await gitExtract(held, fixture);
  const leaf = await gitExtract({ ...held, inputs: { ...held.inputs as object, keys: selected.map(path => ({ path })) } }, fixture);
  const sorted = (items: readonly unknown[]) => items.map(item => JSON.stringify(item)).sort();
  expect(sorted(leaf.vertices ?? [])).toEqual(sorted(full.vertices?.filter(vertex => vertex.kind === 'code.commit' || selected.includes(String(vertex.key['path']))) ?? []));
  expect(sorted(leaf.edges ?? [])).toEqual(sorted(full.edges?.filter(edge => selected.includes(String(edge.from.key['path']))) ?? []));
  expect(leaf.edges?.some(edge => edge.kind === 'code.renamed-from' && edge.discriminator === tip)).toBe(true);
});


test('file planning refuses a history gap that a path-limited leaf cannot see', async () => {
  const folder = join(ROOT, 'history-gap');
  const { git, added, removed, next } = gitHistoryGapFixture(folder);
  expect(git('ls-tree', '--name-only', next)).toBe('kept.txt');
  const request = unit('code.file', fileEdges, pin(folder, 'fixture', next));
  const fixture = context(['kept.txt']);
  const full = await gitExtract(request, fixture);
  if (full.end.state !== 'partial') throw new Error('full history should report the unreadable path');
  for (const hash of [added, removed]) {
    expect(full.end.cause).toContain(`fixture: commit ${hash} path caf\\xe9.txt: non-utf8-path`);
  }
  const leaf = await gitExtract({ ...request, inputs: { ...request.inputs as object, keys: [{ path: 'kept.txt' }] } }, fixture);
  expect(leaf.end.state).toBe('complete');
  await expect(partitioned(gitExtract).planOutput(request, fixture)).rejects.toThrow(full.end.cause);
});
