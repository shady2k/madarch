/**
 * The pinned text index on a real repository and a real product store (ADR 0042, "Required acceptance"; task
 * madarch-64o5.100, step 2; review item 8 of ALX-3285).
 *
 * The case drives the reader's own path and nothing below it: `search_entities` on the product's MCP profile answers
 * `lagging` and asks the store's queue for the revision, the product's fill role claims that job and builds it, and the
 * same call answers `complete` — after a claim that was left behind by a process that died is recovered. The index is
 * built through the plugin host, as the fill role builds it, and its answers are compared with `git grep -F -i` at the
 * pinned commit.
 *
 * It runs one real repository fill and one real plugin read per file, so it is an acceptance, not a suite case:
 * `MADARCH_PINNED_TEXT_ACCEPTANCE=1 scripts/plugin-sandbox-cgroup.sh bun test test/pinned-text-acceptance.test.ts` on a
 * box that delegates a cgroup. With the switch set a machine without a sandbox **fails** this case — an acceptance that
 * silently skips is no acceptance — and without it the case is skipped, as the wiki's real builds are without
 * `MADARCH_WIKI_E2E`.
 */
import { browserFetch, issueCliToken, startBrowserServer as startServer } from './browser-session.js';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { requestStorePreparation, withStorePreparationOwner } from '../src/product/store-preparation.js';
import { knowledgeRootOf, productStoreFolder } from '../src/product/store.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { graphSearch, graphText } from '../src/operations/graph.js';
import { operations } from '../src/operations/registry.js';
import { productWikiBase } from '../src/knowledge/addresses.js';

import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { repositoryFacts } from '../src/graph/records.js';
import { runFillRole } from '../src/knowledge/fill-role.js';
import { openFillRunQueue } from '../src/fill/run-jobs.js';
import { claimPinnedTextIndexes, declarePinnedTextIndexQueue, PINNED_TEXT_QUEUE } from '../src/knowledge/pinned-text-build.js';
import { closeFileTextSessions } from '../src/plugin/file-reads.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { gitEnv } from './git-env.js';
import { makeProduct, SAMPLE_IDENTITY, withRepositoryPluginsOnly } from './knowledge-fixture.js';
import type { UnitToolAnswer } from '../src/fill/commands/types.js';

const ACCEPTANCE = process.env['MADARCH_PINNED_TEXT_ACCEPTANCE'] === '1';
const REPO = 'training';
const MAX_BYTES = 1024 * 1024;
const ROOT = mkdtempSync(join(tmpdir(), 'madarch-pinned-acceptance-'));
const HOME = join(ROOT, 'home');
let repository = '';
let product = '';
let store = '';
let commit = '';

const git = (folder: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd: folder, encoding: 'utf8', env: gitEnv(SAMPLE_IDENTITY), maxBuffer: 64 * 1024 * 1024 });

beforeAll(async () => {
  if (!ACCEPTANCE) return;
  // A sandbox, or the operator's deliberate unconfined run, as the product's own settings may choose: what the case must
  // never do is pass without reading a byte.
  const problem = process.env['MADARCH_PLUGIN_SANDBOX'] === 'off' ? undefined : await sandboxSetupProblem();
  // An acceptance with the switch on and no sandbox is a failure: the case would otherwise pass without reading a byte.
  if (problem !== undefined) throw new Error(`MADARCH_PINNED_TEXT_ACCEPTANCE is set and this machine cannot isolate a plugin: ${problem.message}`);
  repository = join(ROOT, 'repo');
  mkdirSync(join(repository, 'src'), { recursive: true });
  mkdirSync(join(repository, 'assets'), { recursive: true });
  writeFileSync(join(repository, 'README.md'), 'alpha\nbeta gamma\n');
  writeFileSync(join(repository, 'src', 'payments.ts'), 'export const fee = 1; // payout path\n');
  writeFileSync(join(repository, 'src', 'ledger.ts'), 'export const ledger = 2; // payout record\n');
  writeFileSync(join(repository, 'src', 'report.ts'), 'export const report = 3; // payout summary\n');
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

  mkdirSync(HOME, { recursive: true });
  product = makeProduct(HOME, 'pinned-search', repository, REPO);
  withRepositoryPluginsOnly(product);
  store = productStoreFolder(product, knowledgeRootOf(HOME));
}, 300_000);

afterAll(async () => {
  await closeFileTextSessions();
  rmSync(ROOT, { recursive: true, force: true });
});

/** The last answer's data, as the MCP tool carries it. */
function dataOf(answer: UnitToolAnswer): {
  hits: readonly { ref: { uid: string }; kind: string; label: string; match: { field: string } }[];
  total: number; coverage: { graph: string; sourceText: string; excludedReasons?: readonly string[] };
} {
  return (answer.answer as { data: never }).data;
}

/** The page's own meta, where the continuation lives. */
function metaOf(answer: UnitToolAnswer): { readonly nextCursor?: string } {
  return (answer.answer as { _meta?: { nextCursor?: string } })._meta ?? {};
}

/** One git grep at the pinned commit, as repository paths. */
function grepFiles(needle: string): readonly string[] {
  try {
    return git(repository, 'grep', '-F', '-i', '-l', '-z', '-e', needle, commit).split('\0')
      .filter(entry => entry !== '').map(entry => (entry.startsWith(`${commit}:`) ? entry.slice(commit.length + 1) : entry)).sort();
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

test.skipIf(!ACCEPTANCE)('graph.search finds a pinned blob through published REST and the release CLI', async () => await withStorePreparationOwner(async () => {
  const graphContract = withAssertionContract(await readPinnedGraphContract(product));
  await requestStorePreparation(join(store, 'graph'), graphContract);
  const owner = Object.assign(await createDatabaseOwner({ store: join(store, 'graph'), connectOnly: true }), { graphContract });
  const wiki = new KnowledgeProduct({ productFolder: product, storeRoot: knowledgeRootOf(HOME) });
  const role = { stop: false };
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    // The repository's facts: the real fill, as a person's press runs it.
    // The narrow fill a fresh product's operator runs first: the file facts only, which plans the repository and the
    // directories as their dependencies and no history. The pin the reader resolves must still be published.
    const filled = await runFill({
      product, database: owner, home: HOME, runId: 'pinned-acceptance', steps: ['plugin-turns'],
      targets: { kinds: ['code.file'], pluginsOnly: true },
      prepareContract: async held => { await requestStorePreparation(join(store, 'graph'), held); },
    });
    if (!filled.ok) throw new Error(`${product}:1: the fill refused: ${filled.reason}`);
    expect(filled.state).toBe('succeeded');

    // The graph names the pin the file facts were read at, so the reader has a source to resolve.
    expect((await repositoryFacts(owner, REPO))?.asIsCommit).toBe(commit);
    const read = await wiki.sharedGraphRead();
    // A search of other kinds never touches the projection: no job is queued for it (review item 1).
    const otherKindsFirst = dataOf(await read('search_entities', { query: 'payout', kinds: ['unknown.kind'], limit: 20 }));
    expect(otherKindsFirst.coverage.sourceText).toBe('complete');
    expect(otherKindsFirst.hits).toEqual([]);
    const queued = await owner.run(tx => tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1 AND state < 'completed'`, [PINNED_TEXT_QUEUE]));
    expect(queued.rows[0]?.count).toBe(0);
    const binary = join(ROOT, 'madarch');
    const compiled = Bun.spawnSync([process.execPath, 'build', '--compile', 'scripts/madarch.ts', 'src/graph/read-worker.ts', '--outfile', binary]);
    if (compiled.exitCode !== 0) throw new Error(compiled.stderr.toString());
    const appFolder = join(ROOT, 'wiki');
    mkdirSync(appFolder);
    writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Pinned text fixture</title>');
    server = await startServer({ productHome: HOME, appFolder, fillProcess: false, port: 0, log: () => undefined });
    const base = server.url + productWikiBase(basename(product));
    const token = await issueCliToken(server.url, HOME);
    const runCli = async (args: string[], status = 0) => {
      const child = Bun.spawn([binary, ...args, '--api-url', base], {
        stdout: 'pipe', stderr: 'pipe', env: { ...process.env, MADARCH_TOKEN: token },
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (code !== status) throw new Error(`madarch ${args.join(' ')}: expected exit ${status}, got ${code}. ${err} ${out}`);
      return out;
    };
    const needle = 'beta gamma';
    const searchArgs = ['graph', 'search', needle, '--limit', '20', '--json'];
    const searchUrl = `${base}${graphSearch.path!}?query=${encodeURIComponent(needle)}&limit=20`;
    const parity = async (mustQueue = false) => {
      const response = await browserFetch(searchUrl);
      expect(response.status).toBe(200);
      const expected = await response.json();
      expect(graphSearch.output.safeParse(expected).success).toBe(true);
      if (mustQueue) {
        const queued = await owner.run(tx => tx.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1 AND state < $2', [PINNED_TEXT_QUEUE, 'completed']));
        expect(queued.rows[0]?.count).toBe(1);
      }
      expect(JSON.parse(await runCli(searchArgs))).toEqual(expected);
      return dataOf({ answer: expected, isError: false });
    };

    expect(await runCli(['graph', 'search', '--help'])).toContain('Search names, paths, aliases and text');
    const description = JSON.parse(await runCli(['describe', 'graph.search', '--json']));
    const describe = operations.find(entry => entry.id === 'operations.describe')!;
    expect(describe.output.safeParse(description).success).toBe(true);
    const openapiUrl = `${base}/api/openapi.json`;
    const openapi = await browserFetch(openapiUrl).then(result => result.json());
    expect(openapi.paths[graphSearch.path!].get.operationId).toBe(graphSearch.id);
    expect(new URL(openapi.servers[0].url, openapiUrl).href).toBe(base + '/');
    // The first product request queues the cold projection.
    const lagging = await parity(true);
    expect(lagging.hits).toEqual([]);
    expect(lagging.coverage.sourceText).toBe('unavailable');
    expect(lagging.coverage.excludedReasons ?? []).toContain('PINNED_TEXT_INDEX_LAGGING');
    for (let poll = 0; poll < 3; poll++) {
      const cold = JSON.parse(await runCli(searchArgs));
      expect(dataOf({ answer: graphSearch.output.parse(cold), isError: false })).toEqual(lagging);
    }
    const pending = await owner.run(tx => tx.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1 AND state < $2', [PINNED_TEXT_QUEUE, 'completed']));
    expect(pending.rows[0]?.count).toBe(1);
    const badPath = '/api/graph/search?query=x&limit=invalid';
    const [invalid, badStatus] = await browserFetch(base + badPath).then(async response => [await response.json(), response.status]);
    expect(badStatus).toBe(400);
    expect(graphSearch.error.parse(invalid).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/limit' });
    const bad = JSON.parse(await runCli(['graph', 'search', 'x', '--limit', 'invalid', '--json'], 2));
    expect(graphSearch.error.parse(bad)).toEqual(invalid);
    // 2. A worker claims the job and dies: the claim stands, unsettled, until its lease is gone.
    const dead = await openFillRunQueue(owner);
    try {
      await declarePinnedTextIndexQueue(dead);
      const [claimed] = await claimPinnedTextIndexes(dead);
      expect(claimed?.data.revision).toBeDefined();
      // The claim's lease is what the queue reads: a worker that died holds it until `started_on + expire_seconds` passes.
      await owner.transaction('write', async transaction => {
        await transaction.query(`UPDATE pgboss.job SET started_on = clock_timestamp() - make_interval(secs => expire_seconds + 1) WHERE id = $1::uuid`, [claimed!.id]);
      });
    } finally { await dead.stop(); }

    // 3. The product's fill role serves the queue; the reader's next search recovers the dead claim.
    const roleLog: string[] = [];
    const serving = runFillRole({
      knowledgeRoot: knowledgeRootOf(HOME), log: line => roleLog.push(line), idle: () => role.stop,
      openStore: async folder => Object.assign(await createDatabaseOwner({ store: folder, connectOnly: true }), { graphContract }),
    });
    try {
      expect((await read('search_entities', { query: 'payout', limit: 20 })).answer).toBeDefined();
      // The recovery hands the job back as a retry, whose delay the case moves instead of waiting it out.
      await owner.transaction('write', async transaction => {
        await transaction.query(`UPDATE pgboss.job SET start_after = clock_timestamp() WHERE name = $1`, [PINNED_TEXT_QUEUE]);
      });
      // 4. The role builds the revision; the same call answers complete with the source rows.
      let answer = dataOf(await read('search_entities', { query: 'payout', limit: 20 }));
      const deadline = Date.now() + 120_000;
      while (answer.coverage.sourceText === 'unavailable' && Date.now() < deadline) {
        if ((answer.coverage.sourceText as string) === 'unavailable' && !(answer.coverage.excludedReasons ?? []).includes('PINNED_TEXT_INDEX_LAGGING')) {
          throw new Error(`the source text stopped being resolvable: ${JSON.stringify(answer.coverage)}`);
        }
        await Bun.sleep(500);
        answer = dataOf(await read('search_entities', { query: 'payout', limit: 20 }));
      }
      if (answer.coverage.sourceText !== 'complete') {
        throw new Error(`The worker did not publish complete source coverage: ${JSON.stringify(answer.coverage)}\n${roleLog.join('\n')}`);
      }
      expect(answer.coverage.graph).toBe('complete');
      expect(answer.coverage.excludedReasons ?? []).toContain('PINNED_TEXT_BINARY');
      expect(answer.coverage.excludedReasons ?? []).toContain('PINNED_TEXT_OVER_LIMIT');
      const fromSource = answer.hits.filter(hit => hit.match.field === 'source');
      expect(fromSource.map(hit => hit.label).sort()).toEqual([...grepFiles('payout')]);
      expect(answer.total).toBe(grepFiles('payout').length);

      const ready = await parity();
      expect(ready.coverage.sourceText).toBe('complete');
      expect(ready.hits.map(hit => hit.label)).toEqual([...grepFiles(needle)]);
      expect(ready.total).toBe(1);
      const uid = ready.hits[0]!.ref.uid;
      const expectedText = await browserFetch(base + graphText.path!, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: { uid } }),
      }).then(response => response.json());
      expect(graphText.output.safeParse(expectedText).success).toBe(true);
      expect(JSON.parse(await runCli(['graph', 'text', uid, '--json']))).toEqual(expectedText);

      // 5. The lines are the original ones: the renamed README's second-line `beta`, read through the same call.
      const beta = dataOf(await read('search_entities', { query: 'beta', limit: 20 }));
      expect(beta.coverage.sourceText).toBe('complete');
      const firstBeta = beta.hits[0]!;
      const readBack = await read('read_text', { target: { uid: firstBeta.ref.uid }, field: firstBeta.match.field, lineStart: 1, lineEnd: 2 });
      expect(JSON.stringify(readBack.answer)).toContain('beta gamma');
      // Nothing of an excluded blob is ever found.
      for (const needle of ['PNG', 'xxxx']) expect(dataOf(await read('search_entities', { query: needle, limit: 20 })).hits).toEqual([]);

      // 6. A continuation is bound to the projection it was read against: the publication moving makes it stale.
      const first = await read('search_entities', { query: 'payout', limit: 1 });
      const cursor = metaOf(first).nextCursor;
      expect(cursor).toBeDefined();
      // The projection moves (a sweep or a newer revision would do this): the continuation may not shift onto it.
      await owner.transaction('write', async transaction => {
        await transaction.query('DELETE FROM pinned_text_publication WHERE state = $1', ['ready']);
      });
      const stale = await read('search_entities', { query: 'payout', limit: 1, cursor });
      expect((stale.answer as { error?: { code?: string } }).error?.code).toBe('CURSOR_STALE');
    } finally {
      role.stop = true;
      await serving.catch(() => 0);
    }
  } finally {
    role.stop = true;
    await server?.stop();
    await wiki.close();
    await owner.close();
  }
}), 300_000);
