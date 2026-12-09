/**
 * The pinned text index on a real repository and a real product store (ADR 0042, "Required acceptance"; task
 * madarch-64o5.100, step 2).
 *
 * The fixture is the training repository connected to a product and filled by the deterministic repository plugins, so
 * the pins, the file membership and the blobs are the ones a product really has. The index is built through the plugin
 * host — the same `readBlobThroughPlugin` the fill role runs — and its answers are compared with `git grep -F -i` at the
 * pinned commit over the same eligible corpus: the same files, and the same first line where the needle appears.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { commitProduct, generateTrainingRepository, makeProduct } from './knowledge-fixture.js';
import { useExtractedGlossary } from './extracted-glossary-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { readProduct } from '../src/product/manifest.js';
import { readPublishedManifest } from '../src/graph/manifest-publication.js';
import { pinnedTextCorpusIn } from '../src/graph/records.js';
import { resolveFileText } from '../src/knowledge/file-text-kind.js';
import {
  pinnedTextPinsText, pinnedTextPolicy, pinnedTextRepositorySnapshot, pinnedTextSourceRevision,
} from '../src/knowledge/pinned-text-revision.js';
import { buildPinnedTextRevision, type PinnedTextBuildJob } from '../src/knowledge/pinned-text-build.js';
import { readPinnedTextIn } from '../src/knowledge/pinned-text-read.js';
import { visibleSourcePath } from '../src/knowledge/product-pinned-source.js';
import { closeFileTextSessions, readBlobThroughPlugin } from '../src/plugin/file-reads.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { prepareTestProduct } from './prepared-server.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';

const PROJECT = join(import.meta.dir, '..');
const ROOT = mkdtempSync(join(tmpdir(), 'madarch-pinned-acceptance-'));
const PRODUCTS_HOME = join(ROOT, 'products');
let product = '';
let repository = '';
/** The repository's name in the product: the graph's own repository key. */
const REPO = 'training';
let commit = '';
let sandboxProblem: string | undefined;

const git = (folder: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd: folder, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' });

beforeAll(async () => {
  const problem = await sandboxSetupProblem();
  if (problem !== undefined) { sandboxProblem = problem.message; return; }
  mkdirSync(PRODUCTS_HOME, { recursive: true });
  repository = generateTrainingRepository(join(ROOT, 'repository'));
  product = makeProduct(PRODUCTS_HOME, 'pinned-search', repository);
  useExtractedGlossary(product);
  useFixturePlugins(product, ['disk', 'git']);
  commitProduct(product, 'Declare the repository plugins this fill runs');
  // The deterministic repository fill, as a person runs it: it records the tree, the pin and every file's blob.
  execFileSync(process.execPath, ['scripts/madarch.ts', 'fill-stages', '--product', product, '--home', PRODUCTS_HOME, '--json'], {
    cwd: PROJECT, env: { ...process.env, MADARCH_HOME: ROOT }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const read = readProduct(product);
  if (!read.ok) throw new Error(`${read.file}:${read.line}: ${read.message}`);
  expect(read.product.name).toBe('pinned-search');
  commit = git(repository, 'rev-parse', 'HEAD').trim();
}, 600_000);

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
async function grepFiles(needle: string, exclusions: readonly string[], sizeBound: number): Promise<readonly string[]> {
  // A tree-ish argument makes git prefix every path with the revision, which is not a path of the corpus.
  const listed = grepOrEmpty(['-l', '-z'], needle).split('\0')
    .filter(entry => entry !== '').map(entry => (entry.startsWith(`${commit}:`) ? entry.slice(commit.length + 1) : entry));
  const eligible: string[] = [];
  for (const path of listed) {
    if (!visibleSourcePath(path, exclusions)) continue;
    const bytes = Number(git(repository, 'cat-file', '-s', `${commit}:${path}`).trim());
    // A blob past the bound is an explicit exclusion of the index; `git grep` found it, so the two corpora differ there.
    if (bytes > sizeBound) continue;
    // A blob that is not text is no file the index reads: the same rule the plugin host applies.
    const raw = execFileSync('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: repository, maxBuffer: 64 * 1024 * 1024 });
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      if (text.includes('\u0000')) continue;
    } catch { continue; }
    eligible.push(path);
  }
  return eligible.sort();
}

test('the index finds the files git grep finds, at the same lines, on a real repository and store', async () => {
  if (sandboxProblem !== undefined) return;
  const store = productStoreFolder(product, knowledgeRootOf(PRODUCTS_HOME));
  const owner = await createTestDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
  try {
    const manifest = await owner.transaction('snapshot', async transaction => await readPublishedManifest(transaction));
    if (manifest === undefined) throw new Error('the filled store holds no published catalogue');
    const role = resolveFileText(manifest);
    const corpus = await owner.transaction('snapshot', async transaction => await pinnedTextCorpusIn(transaction, [REPO], manifest));
    const pins = corpus.pins.map(pin => ({ repository: pin.repository, commit: pin.commit! }));
    expect(pins).toEqual([{ repository: REPO, commit }]);
    const files = pins.flatMap(pin => pinnedTextRepositorySnapshot(pin, corpus.files.get(pin.repository) ?? [], role.exclusions));
    const roots = { [REPO]: join(product, 'repos', REPO) };
    const job: PinnedTextBuildJob = {
      // The domain the product's own reader population resolves: the same scope `sharedMcpRead` asks for.
      domain: `product:${product}`, pins, pinsText: pinnedTextPinsText(pins), requestedAt: Date.now(),
      revision: pinnedTextSourceRevision(pins, pinnedTextPolicy(role), files), product, roots, files,
    };
    const reads: string[] = [];
    const readBlob = async (ask: Parameters<typeof readBlobThroughPlugin>[0]) => {
      reads.push(ask.blob);
      return await readBlobThroughPlugin({ ...ask, from: 1 }, { store });
    };
    expect(await buildPinnedTextRevision(owner, job, { readBlob })).toBe('sealed');
    expect(reads.length).toBeGreaterThan(0);

    const scope = { domain: job.domain, product, roots, repositories: [REPO] };
    const searched = async (needle: string) => await owner.transaction('snapshot', async transaction =>
      await readPinnedTextIn(transaction, scope, needle, 500));

    for (const needle of ['PaymentService', 'payout']) {
      const found = await searched(needle);
      expect(found.coverage).toBe('complete');
      const expected = await grepFiles(needle, role.exclusions, 1024 * 1024);
      expect([needle, [...found.matches.map(match => match.path)].sort()]).toEqual([needle, [...expected]]);
      // The same first line: `git grep -n` names the line of every match; the index names the line the needle starts on.
      const numbered = grepOrEmpty(['-n'], needle, expected.slice(0, 3)).split('\n').filter(line => line !== '');
      // One row per file names the first line the needle starts on; `git grep -n` lists every matching line.
      const first = new Map<string, number>();
      for (const line of numbered) {
        const held = line.startsWith(`${commit}:`) ? line.slice(commit.length + 1) : line;
        const [path, number] = [held.slice(0, held.indexOf(':')), Number(held.slice(held.indexOf(':') + 1, held.indexOf(':', held.indexOf(':') + 1)))];
        if (!first.has(path) || number < first.get(path)!) first.set(path, number);
      }
      for (const [path, number] of first) {
        const match = found.matches.find(candidate => candidate.path === path);
        expect([path, match?.lineStart]).toEqual([path, number]);
      }
    }
    // The reader's own answer: the product's MCP profile resolves this domain's publication and merges its matches into
    // `search_entities`, with no request waiting on Git.
    const closePreparation = await prepareTestProduct(product, PRODUCTS_HOME);
    const wiki = new KnowledgeProduct({ productFolder: product, storeRoot: knowledgeRootOf(PRODUCTS_HOME) });
    try {
      const read = await wiki.sharedMcpRead();
      const answer = await read('search_entities', { query: 'PaymentService', limit: 20 });
      const data = answer.answer.data as {
        hits: readonly { ref: { uid: string }; kind: string; match: { field: string } }[];
        total: number; coverage: { graph: string; sourceText: string; excludedReasons?: readonly string[] };
      };
      expect(data.coverage.sourceText).toBe('complete');
      expect(data.coverage.graph).toBe('complete');
      expect(data.coverage.excludedReasons ?? []).toEqual([]);
      const fromSource = data.hits.filter(hit => hit.match.field === 'source');
      expect(fromSource.length).toBeGreaterThan(0);
      expect(fromSource.map(hit => hit.kind)).toEqual(fromSource.map(() => role.kind));
      expect(data.total).toBe((await grepFiles('PaymentService', role.exclusions, 1024 * 1024)).length);
    } finally {
      await wiki.close();
      await closePreparation();
    }
    // An unchanged refresh reads nothing: the same revision is already sealed.
    const before = reads.length;
    expect(await buildPinnedTextRevision(owner, job, { readBlob })).toBe('sealed');
    expect(reads.length).toBe(before);
  } finally { await owner.close(); }
}, 600_000);
