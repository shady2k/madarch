
/**
 * A file's existence (madarch-64o5.65): every path the history named is a code.file entity with its latest period of
 * existence, and the current tree is the files whose removal is empty.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extract as gitExtract } from '../plugins/git/main.js';
import gitContract from '../plugins/git/contract.json';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { repositoryFacts, fileFacts } from '../src/graph/index.js';
import { readKindAssertions } from '../src/graph/records.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { readProgress, readRunPlans } from '../src/graph/fill-orchestration.js';
import { GraphReader } from '../src/knowledge/graph-read.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { repositoryContract, repositoryKindReads, repositoryEdgeReads, restrictRepositoryDeclarations } from './repository-contract-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitHistoryGapFixture } from './git-history-gap-fixture.js';

type Context = Parameters<typeof gitExtract>[1];
type Unit = Parameters<typeof gitExtract>[0];

const ROOT = mkdtempSync(join(tmpdir(), 'madarch-git-file-history-'));
const REPOSITORY = join(ROOT, 'repo');
const PRODUCT = join(ROOT, 'product');
const base = (name: string, date: string) => ({
  GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: `${name.toLowerCase().replaceAll(' ', '.')}@example.test`,
  GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: `${name.toLowerCase().replaceAll(' ', '.')}@example.test`,
  GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, TZ: 'UTC', LC_ALL: 'C',
});
const ONE = base('Author One', '2026-01-01T00:00:00+0000');
const TWO = base('Author Two', '2026-01-02T00:00:00+0000');
const THREE = base('Author Two', '2026-01-03T00:00:00+0000');
const priorGit = process.env['MADARCH_TOOL_GIT'];
let first = '', second = '';

function git(folder: string, env: Record<string, string>, ...args: string[]): string {
  return execFileSync('git', args, { cwd: folder, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 }).toString('utf8').trim();
}
function commit(folder: string, env: Record<string, string>, message: string): string {
  git(folder, env, 'add', '-f', '-A');
  git(folder, env, 'commit', '-qm', message);
  return git(folder, env, 'rev-parse', 'HEAD');
}

beforeAll(() => {
  const executable = Bun.which('git');
  if (executable === null) throw new Error('git is required');
  process.env['MADARCH_TOOL_GIT'] = executable;
  mkdirSync(REPOSITORY);
  git(REPOSITORY, ONE, 'init', '-q', '-b', 'main');
  git(REPOSITORY, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(REPOSITORY, 'kept.txt'), 'one\n');
  writeFileSync(join(REPOSITORY, 'gone.txt'), 'gone\n');
  first = commit(REPOSITORY, ONE, 'add two');
  git(REPOSITORY, TWO, 'rm', '-q', 'gone.txt');
  writeFileSync(join(REPOSITORY, 'kept.txt'), 'two\n');
  second = commit(REPOSITORY, TWO, 'delete and change');
  prepareProduct(PRODUCT, REPOSITORY);
});

function prepareProduct(product: string, repository: string): void {
  mkdirSync(join(product, 'repos'), { recursive: true });
  symlinkSync(repository, join(product, 'repos', 'fixture'));
  writeFileSync(join(product, 'workspace.yaml'), `schemaVersion: 1\nid: 8a1c6f2e-4f2b-4b8a-9f7e-1a2b3c4d5e6f\nname: code-data\nrepos:\n  - name: fixture\n    url: file://${repository}\n`);
  seedRepositoryPlugins(product);
  restrictRepositoryDeclarations(product);
  git(product, ONE, 'init', '-q');
  commit(product, ONE, 'Declare repository plugins');
}

afterAll(() => {
  if (priorGit === undefined) delete process.env['MADARCH_TOOL_GIT'];
  else process.env['MADARCH_TOOL_GIT'] = priorGit;
  rmSync(ROOT, { recursive: true, force: true });
});

const current = (folder = REPOSITORY): string[] => git(folder, ONE, 'ls-files').split('\n').filter((path) => path !== '');
const pin = (folder = REPOSITORY, name = 'fixture', commitAt = second) => ({ repository: name, root: folder, commit: commitAt, url: `file://${folder}` });
const context = (files: readonly string[]): Context => ({
  signal: new AbortController().signal,
  progress() {},
  graph: {
    files: async () => files.map((path) => ({ kind: 'code.file', key: { path }, keyEdges:{'code.file-repository':{kind:'code.repository',key:{name:'fixture'}}} })),
    value: async () => 'file://fixture',
  },
} as unknown as Context);
const unit = (kind: string, edgeOutputs: readonly { kind: string; from: string; to: string }[], repository = pin()): Unit => ({
  kind,
  inputs: { repositories: [repository], edgeOutputs, contract: gitContract.outputs },
} as unknown as Unit);
const fileEdges = ['code.renamed-from','code.file-added-in','code.file-removed-in'].map(kind=>({kind,from:'code.file',to:kind==='code.renamed-from'?'code.file':'code.commit'}));
function periodOf(vertex: NonNullable<Awaited<ReturnType<typeof gitExtract>>['vertices']>[number] | undefined, answer: Awaited<ReturnType<typeof gitExtract>>): Record<string,unknown> {
  const commitOf = (kind:string) => answer.edges?.find(edge=>edge.kind===kind && edge.from.key['path']===vertex?.key['path'])?.to.key['hash'] ?? null;
  return {...vertex?.values,added_in:commitOf('code.file-added-in'),removed_in:commitOf('code.file-removed-in')};
}
const commitEdges = gitContract.outputs.edges
  .filter((edge) => edge.kind !== 'code.renamed-from')
  .map((edge) => ({ kind: edge.kind, from: typeof edge.from === 'string' ? edge.from : edge.from[0]!, to: typeof edge.to === 'string' ? edge.to : edge.to[0]! }));

test('a rename into a path the product leaves out keeps no edge to that path (madarch-64o5.83)', async () => {
  // A dependency tree the product excludes: a file moved into it must not leave a touched or renamed-from edge whose end
  // has no vertex — the fill's partition planning refused such an edge ("partition edge has no output identity").
  const moved = join(ROOT, 'excluded-rename');
  mkdirSync(moved);
  git(moved, ONE, 'init', '-q', '-b', 'main');
  git(moved, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(moved, 'util.js'), 'export const util = 1;\n');
  commit(moved, ONE, 'add util.js');
  mkdirSync(join(moved, 'node_modules', 'pkg'), { recursive: true });
  git(moved, ONE, 'mv', 'util.js', 'node_modules/pkg/util.js');
  const renamed = commit(moved, base('Mover', '2026-01-03T00:00:00+0000'), 'move util into a dependency');
  const exclude = ['**/node_modules/**'];
  const answer = await gitExtract({ ...unit('code.file', fileEdges, pin(moved, 'moved', renamed)), inputs: { ...(unit('code.file', fileEdges, pin(moved, 'moved', renamed)).inputs as Record<string, unknown>), exclude } } as Unit, context(['util.js', 'node_modules/pkg/util.js']));
  const paths = (answer.vertices ?? []).filter((vertex) => vertex.kind === 'code.file').map((vertex) => String(vertex.key['path']));
  expect(paths).toEqual(['util.js']);
  const dangling = (answer.edges ?? []).filter((edge) => [String(edge.from.key['path'] ?? ''), String(edge.to.key['path'] ?? '')].some((path) => path.startsWith('node_modules/')));
  expect(dangling).toEqual([]);
});

test('a commit over a tracked dependency path carries no edge to it when the path is excluded (madarch-64o5.74)', async () => {
  // The host now hands the commit unit the file kind's exclusions (their union with its own, madarch-64o5.74). A
  // repository that tracks a dependency tree — the starter set commits `plugins/<plugin>/node_modules` — must give the
  // commit unit no `code.touched` edge to a path `code.file` leaves out, or the edge ends at a vertex no producer writes.
  const tree = join(ROOT, 'excluded-commit');
  mkdirSync(tree);
  git(tree, ONE, 'init', '-q', '-b', 'main');
  git(tree, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(tree, 'app.js'), 'export const app = 1;\n');
  commit(tree, ONE, 'add app.js');
  mkdirSync(join(tree, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(tree, 'node_modules/pkg/index.js'), 'export const dependency = 1;\n');
  const added = commit(tree, TWO, 'add the dependency tree');
  expect(current(tree)).toContain('node_modules/pkg/index.js');
  const held = unit('code.commit', commitEdges, pin(tree, 'tree', added));
  const answer = await gitExtract({ ...held, inputs: { ...(held.inputs as Record<string, unknown>), exclude: ['**/node_modules/**'] } } as Unit, context(['app.js', 'node_modules/pkg/index.js']));
  const touched = (answer.edges ?? []).filter((edge) => edge.kind === 'code.touched').map((edge) => String(edge.to.key['path'])).sort();
  expect(touched).toEqual(['app.js']);
});

test('a backdated side deletion ends a period in ancestry order, not commit-date order', async () => {
  const dag = join(ROOT, 'dag');
  mkdirSync(dag);
  git(dag, ONE, 'init', '-q', '-b', 'main');
  git(dag, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dag, 'README'), 'root\n');
  commit(dag, ONE, 'root');
  git(dag, ONE, 'checkout', '-qb', 'side');
  writeFileSync(join(dag, 'f.txt'), 'side\n');
  const sideAdd = commit(dag, base('Side', '2026-01-10T00:00:00+0000'), 'side adds f.txt');
  git(dag, ONE, 'checkout', '-q', 'main');
  git(dag, base('Main', '2026-01-12T00:00:00+0000'), 'merge', '-s', 'ours', '--no-ff', '-m', 'merge side, ours', 'side');
  git(dag, ONE, 'checkout', '-q', 'side');
  git(dag, base('Side', '2026-01-02T00:00:00+0000'), 'rm', '-q', 'f.txt');
  const sideDelete = commit(dag, base('Side', '2026-01-02T00:00:00+0000'), 'side deletes f.txt, backdated');
  git(dag, ONE, 'checkout', '-q', 'main');
  git(dag, base('Main', '2026-01-13T00:00:00+0000'), 'merge', '-s', 'ours', '--no-ff', '-m', 'merge side again, ours', 'side');
  const tip = git(dag, ONE, 'rev-parse', 'HEAD');
  const answer = await gitExtract(unit('code.file', fileEdges, pin(dag, 'fixture', tip)), context(git(dag, ONE, 'ls-files').split('\n').filter((path) => path !== '')));
  const held = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && String(vertex.key['path']) === 'f.txt');
  expect(periodOf(held,answer)).toMatchObject({ added_in: sideAdd, removed_in: sideDelete, removed_at: '2026-01-02T00:00:00.000Z' });
});

test('every path the history named is a file with its latest period of existence', async () => {
  expect(current()).toEqual(['kept.txt']);
  const answer = await gitExtract(unit('code.file', fileEdges), context(current()));
  const files = (answer.vertices ?? []).filter((vertex) => vertex.kind === 'code.file');
  expect(files.map((vertex) => String(vertex.key['path'])).sort()).toEqual(['gone.txt', 'kept.txt']);
  const byPath = new Map(files.map((vertex) => [String(vertex.key['path']), vertex]));
  expect(periodOf(byPath.get('kept.txt'),answer)).toEqual({
    commit_count: 2, last_change: '2026-01-02T00:00:00.000Z',
    added_at: '2026-01-01T00:00:00.000Z', added_in: first, removed_at: null, removed_in: null,
  });
  expect(periodOf(byPath.get('gone.txt'),answer)).toEqual({
    commit_count: 2, last_change: '2026-01-02T00:00:00.000Z',
    added_at: '2026-01-01T00:00:00.000Z', added_in: first,
    removed_at: '2026-01-02T00:00:00.000Z', removed_in: second,
  });
  for (const [path, vertex] of byPath) expect(vertex.evidence).toEqual({target:{kind:'code.commit',key:{hash:second}},commit:second,path});
});

test('a deletion closes only the path absent from the pinned tree when the graph listing is incomplete', async () => {
  const folder = join(ROOT, 'incomplete-listing');
  mkdirSync(join(folder, 'src'), { recursive: true });
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  for (const path of ['src/a.ts', 'src/b.ts', 'src/c.ts']) writeFileSync(join(folder, path), `${path}\n`);
  commit(folder, ONE, 'add three files');
  git(folder, TWO, 'rm', '-q', 'src/b.ts');
  const deleted = commit(folder, TWO, 'remove one file');
  expect(current(folder)).toEqual(['src/a.ts', 'src/c.ts']);

  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', deleted)), context(['src/a.ts']));
  const files = answer.vertices?.filter((vertex) => vertex.kind === 'code.file') ?? [];
  expect(files.find((vertex) => vertex.key['path'] === 'src/c.ts')?.values).toMatchObject({ removed_at: null });
  expect(files.filter((vertex) => vertex.values?.['removed_at'] !== null).map((vertex) => vertex.key['path'])).toEqual(['src/b.ts']);
  expect(answer.edges?.filter((edge) => edge.kind === 'code.file-removed-in').map((edge) => [edge.from.key['path'], edge.to.key['hash']])).toEqual([['src/b.ts', deleted]]);
});

test('the commits touch a deleted file too, and it keeps its history', async () => {
  const answer = await gitExtract(unit('code.commit', commitEdges), context(current()));
  const touched = (answer.edges ?? []).filter((edge) => edge.kind === 'code.touched');
  const byPath = new Map<string, string[]>();
  for (const edge of touched) {
    const path = String(edge.to.key['path']);
    byPath.set(path, [...(byPath.get(path) ?? []), String(edge.from.key['hash'])]);
  }
  expect([...byPath.keys()].sort()).toEqual(['gone.txt', 'kept.txt']);
  expect(byPath.get('kept.txt')?.sort()).toEqual([first, second].sort());
  expect(byPath.get('gone.txt')?.sort()).toEqual([first, second].sort());
  expect(touched.find((edge) => edge.to.key['path'] === 'gone.txt' && edge.from.key['hash'] === second)?.values).toMatchObject({ change: 'deleted' });
});

test('a fill counts the files whose removal is empty, and dates and commits every file', async () => {
  const owner = await createTestDatabaseOwner({ authenticated:false, graphContract: repositoryContract });
  let graphContract = repositoryContract;
  try {
    const run = await runFill({ product: PRODUCT, database: owner, home: join(ROOT, 'home'), runId: 'code-data', prepareContract: async (contract) => { graphContract = contract; await prepareStore(owner, { contract }); } });
    if (!run.ok) throw new Error(`fill refused: ${run.reason}`);
    expect(run.state).toBe('succeeded');
    const readPeriods = async () => {
      return owner.transaction('snapshot',async tx=>{
        const files=(await readKindAssertions(tx,'vertex','code.file',['added_at','removed_at'],{contract:graphContract,repositoryKinds:['code.file-repository']})).filter(file=>file.assertions.some(assertion=>assertion.repositoryTargets.some(repository=>repository.key['name']==='fixture')));
        const fixtureIds=new Set(files.map(file=>file.id));
        const additions=(await readKindAssertions(tx,'edge','code.file-added-in',[],{contract:graphContract})).filter(edge=>fixtureIds.has(edge.from!));
        const removals=(await readKindAssertions(tx,'edge','code.file-removed-in',[],{contract:graphContract})).filter(edge=>fixtureIds.has(edge.from!));
        const commitOf=async (edges:typeof additions,id:number)=>{
          const edge=edges.find(edge=>edge.from===id);
          if(edge===undefined)return null;
          return (await tx.query<{hash:string}>("SELECT key->>'hash' AS hash FROM node WHERE id=$1",[edge.to])).rows[0]!.hash;
        };
        return await Promise.all(files.map(async file=>({path:String(file.key['path']),added_at:file.values['added_at']??null,removed_at:file.values['removed_at']??null,added_in:await commitOf(additions,file.id),removed_in:await commitOf(removals,file.id)})));
      });
    };
    const periods=(await readPeriods()).sort((a,b)=>a.path<b.path?-1:1);
    expect(periods).toEqual([
      { path: 'gone.txt', added_at: '2026-01-01T00:00:00.000Z', added_in: first, removed_at: '2026-01-02T00:00:00.000Z', removed_in: second },
      { path: 'kept.txt', added_at: '2026-01-01T00:00:00.000Z', added_in: first, removed_at: null, removed_in: null },
    ]);
    // A rerun reads the same first-parent history and states the same periods.
    const rerun = await runFill({ product: PRODUCT, database: owner, home: join(ROOT, 'home'), runId: 'code-data-2', prepareContract: async (contract) => { await prepareStore(owner, { contract }); } });
    if (!rerun.ok) throw new Error(`fill refused: ${rerun.reason}`);
    expect(rerun.state).toBe('succeeded');
    const again=(await readPeriods()).sort((a,b)=>a.path<b.path?-1:1);
    expect(again).toEqual(periods);
    const counted=again.filter(file=>file.removed_at===null).length;
    expect(counted).toBe(current().length);
    expect((await repositoryFacts(owner, 'fixture'))?.fileCount).toBe(current().length);
    const listed = await new GraphReader(owner, () => new Date().toISOString(), undefined, undefined, undefined, repositoryKindReads, repositoryEdgeReads, graphContract)
      .list('code.file', {limit:100});
    expect(listed.rows.filter(row=>row.properties['repositoryName']==='fixture').map(row=>row.properties['path']).sort()).toEqual(['gone.txt','kept.txt']);
    // fileFacts projects current tree paths; deleted paths retain the identities and periods asserted above.
    for (const path of current()) {
      const facts = await fileFacts(owner, 'fixture', path);
      expect(facts).toMatchObject({ commitCount: 2, authors: ['Author One', 'Author Two'] });
      expect(facts?.created?.commit).toBe(first);
      expect(facts?.modified?.commit).toBe(second);
    }
    // The catalogue's class rules reach the plugin, and the file states its class beside its other facts.
    const fileClass=await owner.transaction('snapshot',async tx=>(await readKindAssertions(tx,'vertex','code.file',['class'],{contract:graphContract,repositoryKinds:['code.file-repository']})).filter(file=>file.key['path']==='kept.txt'&&file.assertions.some(assertion=>assertion.repositoryTargets.some(repository=>repository.key['name']==='fixture'))).map(file=>({class:file.values['class']})));
    expect(fileClass).toEqual([{ class: 'code' }]);
  } finally {
    await owner.close();
  }
}, 120_000);

test('a failed file plan leaves the previous Git assertion standing and seals no leaves', async () => {
  const repository = join(ROOT, 'history-gap');
  const product = join(ROOT, 'history-gap-product');
  const { git, previous, priorPath, added, next } = gitHistoryGapFixture(repository);
  prepareProduct(product, repository);
  const owner = await createTestDatabaseOwner({ authenticated: false, graphContract: repositoryContract });
  let contract = repositoryContract;
  try {
    const fill = (runId: string) => runFill({
      product, database: owner, home: join(ROOT, 'history-gap-home'), runId,
      prepareContract: async declared => { contract = declared; await prepareStore(owner, { contract }); },
    });
    git('checkout', '-q', 'previous');
    expect(git('rev-parse', 'HEAD')).toBe(previous);
    const initial = await fill('history-gap-before');
    expect(initial.ok && initial.state).toBe('succeeded');
    const prior = await owner.transaction('snapshot', async tx => {
      const files = await readKindAssertions(tx, 'vertex', 'code.file', ['commit_count'], { contract });
      const file = files.find(row => row.key['path'] === priorPath);
      const sources = await readKindAssertions(tx, 'vertex', 'plugin', ['installation'], { contract });
      const source = sources.find(row => row.values['installation'] === JSON.stringify(['system-engine', 'git']));
      if (file === undefined || source === undefined) throw new Error('the first fill must publish the previous file and its Git source');
      return { id: file.id, source: source.uid };
    });
    const gitOpinions = () => owner.transaction('snapshot', async tx =>
      (await loadAssertions(tx, 'vertex', 'code.file', ['commit_count'], [prior.id], { diagnostics: true })).filter(row => row.source === prior.source));
    const before = await gitOpinions();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ operation: 'assert', active: true, value: 1 });

    git('checkout', '-q', 'main');
    expect(git('rev-parse', 'HEAD')).toBe(next);
    expect(git('log', '--format=%H', next, '--', priorPath)).toBe('');
    const runId = 'history-gap-after';
    const attempt = await fill(runId);
    if (!attempt.ok) throw new Error(attempt.reason);
    expect(attempt.state).not.toBe('succeeded');
    const root = 'plugin-turns/git:code.file';
    const plans = (await readRunPlans(owner, runId, { history: true })).filter(plan => plan.unitId === root || plan.unitId.startsWith(`${root}#`));
    expect(plans.map(plan => plan.unitId)).toEqual([root]);
    const failures = (await readProgress(owner, runId)).filter(event => event.unitId === root && event.kind === 'unit-failed');
    expect(failures.map(event => event.summary).join('\n')).toContain(`fixture: commit ${added} path caf\\xe9.txt: non-utf8-path`);
    expect(await gitOpinions()).toEqual(before);
  } finally {
    await owner.close();
  }
}, 120_000);

test('a path deleted and added again states its latest period', async () => {
  const folder = join(ROOT, 'twice');
  mkdirSync(folder);
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(folder, 'twice.txt'), 'first\n');
  commit(folder, ONE, 'add');
  git(folder, TWO, 'rm', '-q', 'twice.txt');
  commit(folder, TWO, 'delete');
  writeFileSync(join(folder, 'twice.txt'), 'again\n');
  const again = commit(folder, THREE, 'add again');
  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', again)), context(['twice.txt']));
  const file = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === 'twice.txt');
  expect(periodOf(file,answer)).toEqual({
    commit_count: 3, last_change: '2026-01-03T00:00:00.000Z',
    added_at: '2026-01-03T00:00:00.000Z', added_in: again, removed_at: null, removed_in: null,
  });
  expect(file?.evidence).toEqual({target:{kind:'code.commit',key:{hash:again}},commit:again,path:'twice.txt'});
});


test('a removal made by a merge commit is stated by that merge', async () => {
  const folder = join(ROOT, 'merge-removal');
  mkdirSync(folder);
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(folder, 'f.txt'), 'f\n');
  writeFileSync(join(folder, 'base.txt'), 'base\n');
  const added = commit(folder, ONE, 'add');
  git(folder, TWO, 'checkout', '-qb', 'side');
  git(folder, TWO, 'rm', '-q', 'f.txt');
  const deletedOnSide = commit(folder, TWO, 'side deletes f');
  git(folder, TWO, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'base.txt'), 'base changed\n');
  commit(folder, TWO, 'main changes base');
  git(folder, TWO, 'merge', '--no-ff', '-m', 'merge side', 'side');
  const merged = git(folder, TWO, 'rev-parse', 'HEAD');
  expect(current(folder)).toEqual(['base.txt']);
  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', merged)), context(current(folder)));
  const file = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === 'f.txt');
  expect(periodOf(file,answer)).toMatchObject({ added_in: added, removed_in: merged, removed_at: '2026-01-02T00:00:00.000Z' });
  expect(periodOf(file,answer).removed_in).not.toBe(deletedOnSide);
});

test('a deletion discarded by a merge is no removal', async () => {
  const folder = join(ROOT, 'merge-discarded');
  mkdirSync(folder);
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(folder, 'f.txt'), 'f\n');
  writeFileSync(join(folder, 'base.txt'), 'base\n');
  const added = commit(folder, ONE, 'add');
  git(folder, TWO, 'checkout', '-qb', 'side');
  git(folder, TWO, 'rm', '-q', 'f.txt');
  const discarded = commit(folder, TWO, 'side deletes f');
  git(folder, TWO, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'base.txt'), 'base changed\n');
  commit(folder, TWO, 'main changes base');
  git(folder, TWO, 'merge', '-s', 'ours', '--no-ff', '-m', 'keep ours', 'side');
  const merged = git(folder, TWO, 'rev-parse', 'HEAD');
  expect(current(folder)).toEqual(['base.txt', 'f.txt']);
  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', merged)), context(current(folder)));
  const file = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === 'f.txt');
  expect(periodOf(file,answer)).toMatchObject({ added_in: added, removed_in: null, removed_at: null });
  expect(periodOf(file,answer).removed_in).not.toBe(discarded);
});


test('a shallow boundary does not fabricate an addition, and the repository says it is shallow', async () => {
  const origin = join(ROOT, 'shallow-origin');
  mkdirSync(origin);
  git(origin, ONE, 'init', '-q', '-b', 'main');
  git(origin, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(origin, 'a.txt'), 'a\n');
  commit(origin, ONE, 'add a');
  writeFileSync(join(origin, 'b.txt'), 'b\n');
  const tip = commit(origin, TWO, 'add b');
  const clone = join(ROOT, 'shallow-clone');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${origin}`, clone], { env: { ...process.env, ...ONE } });
  expect(current(clone)).toEqual(['a.txt', 'b.txt']);
  const answer = await gitExtract(unit('code.file', fileEdges, pin(clone, 'fixture', tip)), context(current(clone)));
  for (const path of ['a.txt', 'b.txt']) {
    const file = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === path);
    expect(periodOf(file,answer)).toMatchObject({ added_at: null, added_in: null, removed_at: null, removed_in: null });
  }
  const repository = await gitExtract(unit('code.repository', [], pin(clone, 'fixture', tip)), context([]));
  expect(repository.vertices?.find((vertex) => vertex.kind === 'code.repository' && vertex.key['name'] === 'fixture')?.values).toMatchObject({ history_shallow: true });
});


test('a path created and deleted on a side branch is not current', async () => {
  const folder = join(ROOT, 'side-only');
  mkdirSync(folder);
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(folder, 'main.txt'), 'main\n');
  const root = commit(folder, ONE, 'root');
  git(folder, TWO, 'checkout', '-qb', 'side');
  writeFileSync(join(folder, 'side-only.txt'), 'side\n');
  const added = commit(folder, TWO, 'side adds');
  git(folder, TWO, 'rm', '-q', 'side-only.txt');
  const deleted = commit(folder, TWO, 'side deletes');
  git(folder, TWO, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'main.txt'), 'main changed\n');
  commit(folder, TWO, 'main changes');
  git(folder, TWO, 'merge', '--no-ff', '-m', 'merge side', 'side');
  const merged = git(folder, TWO, 'rev-parse', 'HEAD');
  expect(current(folder)).toEqual(['main.txt']);
  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', merged)), context(current(folder)));
  const file = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === 'side-only.txt');
  expect(periodOf(file,answer)).toMatchObject({ added_in: added, removed_in: deleted });
  expect(periodOf(file,answer).added_in).not.toBe(root);
  expect(file?.values?.['removed_at']).not.toBeNull();
  const open = (answer.vertices ?? []).filter((vertex) => vertex.kind === 'code.file' && (vertex.values?.['removed_at'] ?? null) === null);
  expect(open.map((vertex) => String(vertex.key['path']))).toEqual(['main.txt']);
});


test('a shallow boundary elsewhere does not suppress a genuine root addition', async () => {
  const folder = join(ROOT, 'shallow-elsewhere');
  mkdirSync(folder);
  git(folder, ONE, 'init', '-q', '-b', 'main');
  git(folder, ONE, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(folder, 'main.txt'), 'main\n');
  const root = commit(folder, ONE, 'root');
  git(folder, TWO, 'checkout', '-qb', 'side');
  writeFileSync(join(folder, 'side.txt'), 'side\n');
  const side = commit(folder, TWO, 'side adds');
  git(folder, TWO, 'checkout', '-q', 'main');
  writeFileSync(join(folder, 'main.txt'), 'main changed\n');
  commit(folder, TWO, 'main changes');
  git(folder, TWO, 'merge', '--no-ff', '-m', 'merge side', 'side');
  const merged = git(folder, TWO, 'rev-parse', 'HEAD');
  // The side commit is the shallow boundary; the genuine root on the first-parent chain is not.
  writeFileSync(join(folder, '.git', 'shallow'), `${side}\n`);
  const answer = await gitExtract(unit('code.file', fileEdges, pin(folder, 'fixture', merged)), context(current(folder)));
  const main = (answer.vertices ?? []).find((vertex) => vertex.kind === 'code.file' && vertex.key['path'] === 'main.txt');
  expect(periodOf(main,answer)).toMatchObject({ added_in: root, added_at: '2026-01-01T00:00:00.000Z' });
});
