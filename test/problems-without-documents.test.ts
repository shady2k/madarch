/**
 * The Problems page of a product whose manifest declares no `document` kind (madarch-64o5.181): the wiki's frame asks
 * `GET /api/problems` on every page it opens, and the catalogue's semantic roles are the product's — a product that
 * declares no documents has none to project, and its Problems list and count answer HTTP 200 instead of a refusal that
 * would leave every page's frame without a count.
 *
 * The fixture is a product whose manifest declares its tasks, its repositories and no `document` role at all: the
 * read that used to refuse is the document projection (`src/knowledge/anchors.ts`), not the tasks' or the files'.
 */
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateProductManifests, publishValidatedManifests, startupBinding } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import type { ProblemGroupPage, ProblemSummary } from '../src/loop/views.js';
import { traceFiles } from '../src/obs/trace.js';
import { TraceSpanReader } from '../src/obs/trace-report.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import type { ProblemLink } from '../src/problems/types.js';
import { type StartedServer } from '../src/server/http.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

/**
 * A product the wiki serves: a task kind with the `problem-task` role the Problems page links tasks through, and a
 * repository kind with the `repository` role the file index reads. No `document` kind and no `semantic-bindings.document`.
 */
const MANIFEST = `kinds:
  product:
    source: graph
    title: title
    key: [slug]
    fields:
      - { name: slug, type: text, producers: [start] }
      - { name: title, type: text, producers: [start] }
  code.repository:
    source: graph
    title: repo-name
    key: [name]
    fields:
      - { name: name, type: text, producers: [agent] }
      - { name: url, type: text, nullable: true, producers: [agent] }
      - { name: default_branch, type: text, nullable: true, producers: [agent] }
      - { name: tree_snapshot, type: text, nullable: true, producers: [agent] }
      - { name: history_shallow, type: boolean, nullable: true, producers: [agent] }
  code.file:
    source: graph
    key: [repository, path]
    fields:
      - { name: repository, type: text, producers: [fixture] }
      - { name: path, type: text, producers: [fixture] }
      - { name: lines, type: bigint, nullable: true, producers: [fixture] }
  task:
    source: graph
    title: title
    key: [key]
    fields:
      - { name: key, type: text, producers: [agent] }
      - { name: title, type: text, producers: [agent] }
      - { name: description, type: text, nullable: true, producers: [agent] }
      - { name: status, type: text, nullable: true, producers: [agent] }
      - { name: tracker, type: text, producers: [agent] }
edges:
  - name: task-problem
    from: [task]
    to: [system.problem]
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
    labels:
      en: { out: tracks problem, in: tracked by task }
      ru: { out: решает проблему, in: решается задачей }
semantic-bindings:
  repository:
    kind: code.repository
    fields:
      name: name
      url: url
      default_branch: default_branch
      tree_snapshot: tree_snapshot
      history_shallow: history_shallow
  problem-task:
    kind: task
    fields: { title: title, description: description, status: status, tracker: tracker, key: key }
    edges:
      problems: { kind: task-problem, direction: from }
problems:
  thresholds: { largeFileLines: 600 }
  rules:
    large-file: { predicate: large-file, kind: large-file, sonar: code-smell, severity: minor, section: code, action: task, label: { en: Large file, ru: Большой файл } }
`;

const PRODUCT = 'no-documents';
let root = '';
let home = '';
let server: StartedServer | undefined;
let fixture: Awaited<ReturnType<typeof prepareProduct>> | undefined;

async function prepareProduct(id: string) {
  const folder = join(home, id);
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), `schemaVersion: 1\nid: ${id}\nname: ${id}\n`);
  writeFolderManifest(folder, MANIFEST);
  const env = gitEnv(SAMPLE_IDENTITY);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder, env });
  execFileSync('git', ['add', '-A'], { cwd: folder, env });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'a product with no document kind'], { cwd: folder, env });
  const validation = validateProductManifests(folder);
  if (!validation.ok || validation.value === undefined) throw new Error(`${folder}:1: the fixture manifest is refused: ${JSON.stringify(validation.ok ? [] : validation.findings)}`);
  // The wiki reads the catalogue the graph holds, not the checkout (madarch-hsqs stage C): the fixture publishes it the
  // way a start does, into the store the wiki opens for this product.
  const store = productStoreFolder(folder, knowledgeRootOf(home));
  const contract = withManifestContract(graphContractOf(validation.value.manifest));
  const owner = await createTestDatabaseOwner({ store: storeDatabasePath(store), graphContract: contract });
  try {
    await publishValidatedManifests(owner, validation.value);
    setManifestPublicationState(folder, { status: 'published' });
    return { owner, contract };
  } catch (error) {
    await owner.close();
    throw error;
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-problems-no-documents-'));
  home = join(root, 'products');
  fixture = await prepareProduct(PRODUCT);
  const app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title>\n');
  const previousDetail = process.env['MADARCH_TRACE_DETAIL'];
  process.env['MADARCH_TRACE_DETAIL'] = '1';
  try {
    server = await startServer({ productHome: home, knowledgeRoot: knowledgeRootOf(home), appFolder: app, env: gitEnv(SAMPLE_IDENTITY), port: 0, fillProcess: false, log: () => undefined, errorLog: () => undefined });
  } finally {
    if (previousDetail === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
    else process.env['MADARCH_TRACE_DETAIL'] = previousDetail;
  }
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await fixture?.owner.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

/** The Problems answers of the fixture product, read the way the wiki's frame reads them. */
type ProblemCount = Pick<ProblemSummary, 'revision' | 'open' | 'closed' | 'dismissed' | 'sections'>;
async function problems(): Promise<{ status: number; body: ProblemSummary }>;
async function problems(query: '?count=1'): Promise<{ status: number; body: ProblemCount }>;
async function problems(query: `?rule=${string}`): Promise<{ status: number; body: ProblemGroupPage }>;
async function problems(query = ''): Promise<{ status: number; body: ProblemSummary | ProblemCount | ProblemGroupPage }> {
  const response = await browserFetch(`${server!.url}/products/${PRODUCT}/api/problems${query}`, { headers: { accept: 'application/json' } });
  return { status: response.status, body: (await response.json()) as ProblemSummary | ProblemCount | ProblemGroupPage };
}

test('Problems without documents lists and counts every finding, even after a task is linked', async () => {
  const [{ status, body }, count, graph] = await Promise.all([
    problems(),
    problems('?count=1'),
    browserFetch(`${server!.url}/products/${PRODUCT}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __typename }' }),
    }),
  ]);
  expect(graph.status).toBe(200);
  expect(await graph.json()).toEqual({ data: { __typename: 'Query' } });
  expect(status).toBe(200);
  expect(body).toMatchObject({ categories: [], sections: { code: 0, documents: 0, wiki: 0 }, open: 0, closed: 0, dismissed: 0 });
  expect('problems' in body).toBe(false);
  expect(count).toEqual({ status: 200, body: { revision: body.revision, open: body.open, closed: body.closed, dismissed: body.dismissed, sections: body.sections } });
  const notes = body.notes.map((note) => note.message);
  // A declared role's own faults stay refusals; a role the product does not declare is no fault of the page.
  expect(notes.filter((note) => note.includes('semantic role "document"'))).toEqual([]);
  expect(notes.filter((note) => note.includes('could not be listed'))).toEqual([]);
  const { owner, contract } = fixture!;
  const addLargeFiles = async (paths: string[]) => await owner.transaction('write', async tx => {
    const authenticated = await startupBinding(tx, contract, 'fixture');
    bindWriteCapability(tx, authenticated.binding);
    await publishGraphDrafts(tx, contract, {
      vertices: paths.map(path => ({
        kind: 'code.file', key: { repository: 'sample', path }, values: { lines: 731 }, producer: 'fixture', producerVersion: '1',
      })),
      removals: [],
    });
  });
  await addLargeFiles(['src/alpha.ts', 'src/beta.ts']);
  const beforeSummary = await problems();
  expect(beforeSummary.status).toBe(200);
  const largeFileRule = beforeSummary.body.categories[0]!.rule;
  const before = await problems(`?rule=${encodeURIComponent(largeFileRule)}&offset=0&limit=50`);
  expect(before.status).toBe(200);
  expect(before.body.problems.map(problem => problem.file)).toEqual(['src/alpha.ts', 'src/beta.ts']);
  const finding = before.body.problems[0]!;
  const created = await browserFetch(`${server!.url}/products/${PRODUCT}/api/problem-task`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: finding.id }),
  });
  const result = await created.json() as { state: string; task: ProblemLink };
  expect(created.status, JSON.stringify(result)).toBe(201);
  expect(result.state).toBe('created');
  expect(result.task.label).toBe('Fix: Large file — src/alpha.ts:1');
  expect(result.task.href).toMatch(/^\/e\/task\/[0-9a-f-]+$/);

  expect(await problems('?count=1')).toMatchObject({
    status: 200, body: { open: 2, closed: 0, dismissed: 0, sections: { code: 2, documents: 0, wiki: 0 } },
  });

  await addLargeFiles(['src/gamma.ts', 'src/omega.ts']);
  const summary = await problems();
  expect(summary.status).toBe(200);
  const listing = await problems(`?rule=${encodeURIComponent(largeFileRule)}&offset=0&limit=50`);
  expect(listing.status).toBe(200);
  expect(listing.body.problems.map(({ file, task }) => [file, task])).toEqual([
    ['src/alpha.ts', result.task], ['src/beta.ts', undefined], ['src/gamma.ts', undefined], ['src/omega.ts', undefined],
  ]);
  const { open, closed, dismissed, sections } = summary.body;
  expect({ open, closed, dismissed, sections }).toEqual({
    open: 4, closed: 0, dismissed: 0, sections: { code: 4, documents: 0, wiki: 0 },
  });
  expect(await problems('?count=1')).toEqual({ status: 200, body: { revision: summary.body.revision, open, closed, dismissed, sections } });

  const dismissal = await browserFetch(`${server!.url}/products/${PRODUCT}/api/problem-dismiss`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: finding.id, reason: 'This file is an exception.' }),
  });
  expect(dismissal.status, await dismissal.clone().text()).toBe(201);
  expect(await dismissal.json()).toMatchObject({ committed: true });
  const commit = execFileSync('git', ['show', '-s', '--format=%an%n%ae%n%cn%n%ce'], {
    cwd: join(home, PRODUCT), env: gitEnv(SAMPLE_IDENTITY), encoding: 'utf8',
  }).trim().split('\n');
  expect(commit).toEqual([SAMPLE_IDENTITY.GIT_AUTHOR_NAME, SAMPLE_IDENTITY.GIT_AUTHOR_EMAIL, 'madarch', 'madarch@localhost']);

  await server!.stop();
  server = undefined;
  const spans = new TraceSpanReader().read(traceFiles(knowledgeRootOf(home))[0]!.file);
  const requests = spans.filter(span => span.name === 'http.request' && span.attributes['url.path'] === '/api/problems')
    .sort((a, b) => a.start - b.start);
  const fileReads = spans.filter(span => span.name === 'graph.records.kind' && span.attributes['graph.kind'] === 'code.file');
  // The summary reads file facts once; the group page reuses the cached summary and links only its slice (1 read);
  // a count for the same revision reuses the completed summary without reading any file facts again.
  expect(requests.slice(2).map(request => fileReads.filter(span => span.traceId === request.traceId).length)).toEqual([1, 0, 1, 1, 1, 0]);
}, 120_000);
