/**
 * The pinned text index on a real repository and a real store (ADR 0042, "Required acceptance"; task madarch-64o5.100,
 * step 2).
 *
 * The fixture is a real Git repository with a renamed README, a binary blob and a blob past the size bound, connected to a
 * product and filled by the deterministic repository plugins, so the pins, the file membership and the blobs are the ones
 * a product really has. The index is built through the plugin host — the same `readBlobThroughPlugin` the fill role runs —
 * and its answers are compared with `git grep -F -i` at the pinned commit over the same eligible corpus: the same files,
 * the same first line. The renamed file is the one the contract names: its bytes did not change, its path did.
 *
 * The case drives one real fill and one real plugin read per file, so it runs where a stage's acceptance runs and not in
 * the blocking suite: `MADARCH_PINNED_TEXT_ACCEPTANCE=1 scripts/plugin-sandbox-cgroup.sh bun test
 * test/pinned-text-acceptance.test.ts` on a box that delegates a cgroup. Without the variable the case is skipped, as the
 * wiki's real builds are without `MADARCH_WIKI_E2E`.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { restrictRepositoryDeclarations } from './repository-contract-fixture.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { gitEnv } from './git-env.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { runFill } from '../src/fill/run.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { readPublishedManifest } from '../src/graph/manifest-publication.js';
import { pinnedTextCorpusIn } from '../src/graph/records.js';
import { resolveFileText } from '../src/knowledge/file-text-kind.js';
import {
  pinnedTextPinsText, pinnedTextPolicy, pinnedTextRepositorySnapshot, pinnedTextSourceRevision,
} from '../src/knowledge/pinned-text-revision.js';
import { buildPinnedTextRevision, type PinnedTextBuildJob } from '../src/knowledge/pinned-text-build.js';
import { readPinnedTextIn, type PinnedTextScope } from '../src/knowledge/pinned-text-read.js';
import { visibleSourcePath } from '../src/knowledge/product-pinned-source.js';
import { closeFileTextSessions, readBlobThroughPlugin } from '../src/plugin/file-reads.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { sharedGraphRead } from '../src/mcp/shared-reads.js';

const IDENTITY = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
const REPO = 'training';
const ACCEPTANCE = process.env['MADARCH_PINNED_TEXT_ACCEPTANCE'] === '1';
const MAX_BYTES = 1024 * 1024;
const ROOT = mkdtempSync(join(tmpdir(), 'madarch-pinned-acceptance-'));
const pluginStore = join(ROOT, 'plugin-store');
let repository = '';
let product = '';
let commit = '';
let sandboxProblem: string | undefined;

const git = (folder: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd: folder, encoding: 'utf8', env: gitEnv(IDENTITY), maxBuffer: 64 * 1024 * 1024 });

beforeAll(async () => {
  if (!ACCEPTANCE) return;
  const problem = await sandboxSetupProblem();
  if (problem !== undefined) { sandboxProblem = problem.message; return; }
  repository = join(ROOT, 'repo');
  mkdirSync(join(repository, 'src'), { recursive: true });
  mkdirSync(join(repository, 'assets'), { recursive: true });
  writeFileSync(join(repository, 'README.md'), 'alpha\nbeta gamma\n');
  writeFileSync(join(repository, 'src', 'payments.ts'), 'export const fee = 1; // C++ payout\n');
  writeFileSync(join(repository, 'assets', 'logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  writeFileSync(join(repository, 'big.txt'), `${'x'.repeat(MAX_BYTES + 1024)}\n`);
  git(repository, 'init', '--quiet', '--initial-branch=main');
  git(repository, 'add', '-A');
  git(repository, 'commit', '--quiet', '-m', 'The first state');
  // The renamed README: the same bytes under another path at the pin.
  mkdirSync(join(repository, 'docs'), { recursive: true });
  git(repository, 'mv', 'README.md', 'docs/README.md');
  git(repository, 'commit', '--quiet', '-m', 'Move the README under docs');
  commit = git(repository, 'rev-parse', 'HEAD').trim();

  // The product carries only the repository producers, as the fill a repository pass needs: the plan stays small and the
  // declaration check sees no plugin whose kinds the restricted catalogue dropped.
  product = join(ROOT, 'home', 'pinned-search');
  mkdirSync(join(product, 'repos'), { recursive: true });
  symlinkSync(repository, join(product, 'repos', REPO));
  // `linked` is the manifest's own declaration that this repository is the checkout it links: without it the host
  // refuses to read a blob through a folder the product does not hold.
  writeFileSync(join(product, 'workspace.yaml'), `schemaVersion: 1\nid: 8a1c6f2e-4f2b-4b8a-9f7e-1a2b3c4d5e6f\nname: pinned-search\nrepos:\n  - name: ${REPO}\n    url: file://${repository}\n    linked: true\n`);
  seedRepositoryPlugins(product);
  restrictRepositoryDeclarations(product);
  git(product, 'init', '--quiet');
  git(product, 'add', '-A');
  git(product, 'commit', '--quiet', '-m', 'Run only the repository plugins');
}, 300_000);

afterAll(async () => {
  await closeFileTextSessions();
  rmSync(ROOT, { recursive: true, force: true });
});

/** One git grep at the pinned commit: no match is an empty answer, not a failure of the command. */
function grepOrEmpty(options: readonly string[], needle: string, paths: readonly string[] = []): string {
  try {
    return git(repository, 'grep', '-F', '-i', ...options, '-e', needle, commit, '--', ...paths);
  } catch (error) {
    if ((error as { status?: number }).status === 1) return '';
    throw error;
  }
}

/** The files `git grep -F -i` finds the needle in, at the pinned commit, restricted to the eligible corpus. */
function grepFiles(needle: string, exclusions: readonly string[]): readonly string[] {
  // A tree-ish argument makes git prefix every path with the revision, which is not a path of the corpus.
  const listed = grepOrEmpty(['-l', '-z'], needle).split('\0')
    .filter(entry => entry !== '').map(entry => (entry.startsWith(`${commit}:`) ? entry.slice(commit.length + 1) : entry));
  const eligible = listed.filter((path) => {
    if (!visibleSourcePath(path, exclusions)) return false;
    // A blob past the bound is an explicit exclusion of the index; `git grep` finds it, so the two corpora differ there.
    if (Number(git(repository, 'cat-file', '-s', `${commit}:${path}`).trim()) > MAX_BYTES) return false;
    // A blob that is not text is no file the index reads: the same rule the plugin host applies.
    const raw = execFileSync('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: repository, maxBuffer: 64 * 1024 * 1024 });
    try {
      if (new TextDecoder('utf-8', { fatal: true }).decode(raw).includes('\u0000')) return false;
    } catch { return false; }
    return true;
  });
  return eligible.sort();
}

test.skipIf(!ACCEPTANCE)('the index finds what git grep finds, at the same lines, and names its exclusions', async () => {
  if (sandboxProblem !== undefined) return;
  const owner = await createTestDatabaseOwner();
  try {
    const home = join(ROOT, 'home');
    const contract = await readPinnedGraphContract(product);
    await prepareStore(owner, { contract });
    const filled = await runFill({
      product, database: owner, home, runId: 'pinned-acceptance', steps: ['plugin-turns'],
      prepareContract: async held => { await prepareStore(owner, { contract: held }); },
    });
    if (!filled.ok) throw new Error(`${product}:1: the fill refused: ${filled.reason}`);
    expect(filled.state).toBe('succeeded');



    const manifest = await owner.transaction('snapshot', async transaction => await readPublishedManifest(transaction));
    if (manifest === undefined) throw new Error('the filled store holds no published catalogue');
    const role = resolveFileText(manifest);
    const corpus = await owner.transaction('snapshot', async transaction => await pinnedTextCorpusIn(transaction, [REPO], manifest));
    // The pin the graph states is HEAD, and the corpus is the tree at it: the renamed file stands under docs/.
    expect(corpus.pins).toEqual([{ repository: REPO, commit }]);
    expect([...corpus.files.get(REPO)!].map(file => [file.path, file.bytes !== null && file.bytes > MAX_BYTES]).sort())
      .toEqual([['assets/logo.bin', false], ['big.txt', true], ['docs/README.md', false], ['src/payments.ts', false]]);
    const pins = [{ repository: REPO, commit }];
    const files = pinnedTextRepositorySnapshot(pins[0]!, corpus.files.get(REPO)!, role.exclusions);
    const job: PinnedTextBuildJob = {
      domain: `product:${product}`, pins, pinsText: pinnedTextPinsText(pins), requestedAt: Date.now(),
      revision: pinnedTextSourceRevision(pins, pinnedTextPolicy(role), files), product,
      roots: { [REPO]: join(product, 'repos', REPO) }, files,
    };
    const reads: string[] = [];
    const readBlob = async (ask: Parameters<typeof readBlobThroughPlugin>[0]) => {
      reads.push(ask.blob);
      // The machine store the release's plugin dependencies are restored from, as a role's read names it.
      return await readBlobThroughPlugin({ ...ask, from: 1 }, { store: pluginStore });
    };

    expect(await buildPinnedTextRevision(owner, job, { readBlob })).toBe('sealed');

    // The two text files only: the binary and the over-limit blob are exclusions, never reads.
    expect(reads.length).toBe(2);

    const scope: PinnedTextScope = { domain: job.domain, product, roots: job.roots, repositories: [REPO] };
    const searched = async (needle: string) => await owner.transaction('snapshot', async transaction =>
      await readPinnedTextIn(transaction, scope, needle, 500));

    for (const needle of ['beta', 'payout', 'C++', 'et']) {
      const found = await searched(needle);
      // A known policy, binary or over-limit exclusion is reported, not an incomplete coverage of the eligible corpus.
      expect(found.coverage).toBe('complete');
      expect(found.excludedReasons).toEqual(['PINNED_TEXT_BINARY', 'PINNED_TEXT_OVER_LIMIT']);
      expect([needle, [...found.matches.map(match => match.path)].sort()]).toEqual([needle, [...grepFiles(needle, role.exclusions)]]);
      const numbered = grepOrEmpty(['-n'], needle, found.matches.map(match => match.path)).split('\n').filter(line => line !== '');
      const first = new Map<string, number>();
      for (const line of numbered) {
        const held = line.startsWith(`${commit}:`) ? line.slice(commit.length + 1) : line;
        const [path, number] = [held.slice(0, held.indexOf(':')), Number(held.slice(held.indexOf(':') + 1, held.indexOf(':', held.indexOf(':') + 1)))];
        if (!first.has(path) || number < first.get(path)!) first.set(path, number);
      }
      for (const [path, number] of first) {
        expect([path, found.matches.find(match => match.path === path)?.lineStart]).toEqual([path, number]);
      }
    }
    // The renamed file's second-line `beta`, from the original line, and nothing of an excluded blob.
    const beta = await searched('beta');
    expect(beta.matches).toEqual([{ uid: expect.any(String), path: 'docs/README.md', lineStart: 2, lineEnd: 2, preview: 'beta gamma' }]);
    for (const needle of ['PNG', 'xxxx']) expect((await searched(needle)).total).toBe(0);

    // The merged search the product's profile answers: one row per UID, the source's provenance and no wait on Git.
    const shared = sharedGraphRead({
      owner, folder: product,
      sourceText: async ask => await readPinnedTextIn(ask.transaction, scope, ask.needle, ask.limit),
    });
    const answer = await shared('search_entities', { query: 'payout', limit: 20 });
    const data = (answer.answer as { data: {
      hits: readonly { ref: { uid: string }; kind: string; label: string; match: { field: string } }[];
      total: number; coverage: { graph: string; sourceText: string; excludedReasons?: readonly string[] };
    } }).data;
    expect(data.coverage).toMatchObject({ graph: 'complete', sourceText: 'complete' });
    expect(data.coverage.excludedReasons).toEqual(['PINNED_TEXT_BINARY', 'PINNED_TEXT_OVER_LIMIT']);
    expect(data.hits.filter(hit => hit.match.field === 'source').map(hit => [hit.kind, hit.label]))
      .toEqual([[role.kind, 'src/payments.ts']]);
    expect(data.total).toBe(1);

    // An unchanged refresh reads nothing: the same revision is already sealed.
    const before = reads.length;

    expect(await buildPinnedTextRevision(owner, job, { readBlob })).toBe('sealed');

    expect(reads.length).toBe(before);
  } finally { await owner.close(); }
}, 300_000);
