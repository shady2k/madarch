/**
 * The repository's own pin edge (ADR 0042, "Landing (step 2)"; ALX-3285 review of PR #572, blocker 1).
 *
 * A fill that publishes code facts publishes the pin those facts were read at, and the pin has exactly one owner: the
 * repository's turn, even though the commit stands later in the plugin's output order. Before this rule lived in
 * `edgeOwner` the edge was added to the plan outside the ownership check, so the repository turn did not own it: a
 * second fill did not see its own earlier pin, could not retract it, and the graph ended up with two active as-is edges —
 * which makes `read_text` answer `evidenceUnavailable` for every file and lets a reader resolve the older commit.
 *
 * These cases bake a real repository, a real store and the deterministic repository plugins: no agent, no sandbox-only
 * path, so they run in the blocking shards (with `MADARCH_PLUGIN_SANDBOX=off` on a machine that delegates no cgroup).
 */
import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { gitEnv } from './git-env.js';
import { makeProduct, SAMPLE_IDENTITY, withRepositoryPluginsOnly } from './knowledge-fixture.js';
import { readPinnedGraphContract } from '../src/product/preparation-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { readKindAssertions, repositoryFacts } from '../src/graph/records.js';
import { runFill } from '../src/fill/run.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';

const ROOT = mkdtempSync(join(tmpdir(), 'madarch-pin-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const git = (folder: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd: folder, encoding: 'utf8', env: gitEnv(SAMPLE_IDENTITY) });

/** One repository with a first commit: the pin a fill reads every fact at. */
function repositoryOf(name: string): string {
  const folder = join(ROOT, `repo-${name}`);
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'alpha\nbeta gamma\n');
  writeFileSync(join(folder, 'src', 'payments.ts'), 'export const fee = 1; // payout path\n');
  git(folder, 'init', '--quiet', '--initial-branch=main');
  git(folder, 'add', '-A');
  git(folder, 'commit', '--quiet', '-m', 'The first state');
  return folder;
}

/** One product over a repository, with the deterministic repository plugins and no agent. */
function productOf(name: string, repository: string): string {
  const product = makeProduct(join(ROOT, `home-${name}`), name, repository, 'repo');
  withRepositoryPluginsOnly(product);
  return product;
}

/** One narrow fill: the kinds the case names, planned with the repository and its directories as their dependencies. */
async function fill(product: string, owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, kinds: readonly string[], sequence: number) {
  return await runFill({
    product, database: owner, home: join(ROOT, `fill-home-${product.replaceAll('/', '_')}`), runId: `pin-${String(sequence)}`,
    steps: ['plugin-turns'], targets: { kinds, pluginsOnly: true },
    prepareContract: async held => { await prepareTestStore(owner, { contract: held }); },
  });
}

/** The repository's active as-is edges: the pins a reader resolves. */
async function pins(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, manifest: KindsManifest) {
  return await owner.transaction('snapshot', async transaction =>
    await readKindAssertions(transaction, 'edge', 'code.as-is', [], { contract: withAssertionContract(manifest), currentValues: true }));
}

test('two file fills leave one active pin, at the later commit', async () => {
  const repository = repositoryOf('twice');
  const first = git(repository, 'rev-parse', 'HEAD').trim();
  const product = productOf('pin-twice', repository);
  const owner = await createTestDatabaseOwner();
  try {
    const contract = withAssertionContract(await readPinnedGraphContract(product));
    await prepareTestStore(owner, { contract });
    expect((await fill(product, owner, ['code.file'], 1)).state).toBe('succeeded');
    const published = await owner.transaction('snapshot', async transaction => await readManifest(transaction));
    // The first fill publishes the pin of the commit it read.
    expect((await repositoryFacts(owner, 'repo'))?.asIsCommit).toBe(first);
    expect(await pins(owner, published)).toHaveLength(1);

    // A second commit, then the same narrow fill: the repository turn owns the pin, so it retracts the old one.
    writeFileSync(join(repository, 'src', 'payments.ts'), 'export const fee = 2; // payout path\n');
    git(repository, 'add', '-A');
    git(repository, 'commit', '--quiet', '-m', 'The second state');
    const second = git(repository, 'rev-parse', 'HEAD').trim();
    expect(second).not.toBe(first);
    expect((await fill(product, owner, ['code.file'], 2)).state).toBe('succeeded');
    expect((await repositoryFacts(owner, 'repo'))?.asIsCommit).toBe(second);
    // Exactly one active as-is edge, and it is the later commit: two leave `read_text` and the search without one pin.
    expect(await pins(owner, published)).toHaveLength(1);
  } finally { await owner.close(); }
}, 300_000);

test('a commit fill publishes the pin in the repository turn, once', async () => {
  const repository = repositoryOf('commit');
  const commit = git(repository, 'rev-parse', 'HEAD').trim();
  const product = productOf('pin-commit', repository);
  const owner = await createTestDatabaseOwner();
  try {
    const contract = withAssertionContract(await readPinnedGraphContract(product));
    await prepareTestStore(owner, { contract });
    const filled = await fill(product, owner, ['code.commit'], 3);
    expect(filled.state).toBe('succeeded');
    expect((await repositoryFacts(owner, 'repo'))?.asIsCommit).toBe(commit);
    const published = await owner.transaction('snapshot', async transaction => await readManifest(transaction));
    // The commit kind was planned and its turn ran: the repository turn still owns the pin, so it is written once.
    expect(await pins(owner, published)).toHaveLength(1);
  } finally { await owner.close(); }
}, 300_000);

/** The manifest the store published, as the edge reads take it. */
async function readManifest(transaction: import('../src/history-types.js').OuterTransaction): Promise<KindsManifest> {
  const { readPublishedManifest } = await import('../src/graph/manifest-publication.js');
  const held = await readPublishedManifest(transaction);
  if (held === undefined) throw new Error('the store holds no published catalogue');
  return held;
}
