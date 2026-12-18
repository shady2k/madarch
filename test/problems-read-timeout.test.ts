/**
 * A Problems read that meets its deadline is a timeout, not an empty page (ALX-2100). The listing answered a fabricated
 * empty listing with `open: 0`, so the sidebar said «nothing waits for you», the page said there were no problems, and
 * pressing «Не проблема» or «Создать задачу» on a problem the page had just listed answered a false 404. The three
 * paths now say the timeout they met, and no count of zero stands for a listing that was never read.
 */
import { browserFetch } from './browser-session.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import type { StartedServer } from '../src/server/http.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { startPreparedServer } from './prepared-server.js';
import { createTestDatabaseOwner } from './test-database.js';

/** A product the wiki serves: three kinds, a repository role and the `problem-task` binding the two presses use. */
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
  problem-task:
    kind: task
    fields: { title: title, description: description, status: status, tracker: tracker, key: key }
    edges:
      problems: { kind: task-problem, direction: from }
`;

const PRODUCT = 'problems-timeout';
/** The deadline every request of the fixture may take: a store read cannot finish inside it. */
const DEADLINE_MS = 1;
let root = '';
let server: StartedServer | undefined;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-problems-timeout-'));
  const home = join(root, 'products');
  const folder = join(home, PRODUCT);
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFileSync(join(folder, 'workspace.yaml'), `schemaVersion: 1\nid: ${PRODUCT}\nname: ${PRODUCT}\n`);
  writeFolderManifest(folder, MANIFEST);
  const env = gitEnv(SAMPLE_IDENTITY);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder, env });
  execFileSync('git', ['add', '-A'], { cwd: folder, env });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'a product whose problems read meets its deadline'], { cwd: folder, env });
  const validation = validateProductManifests(folder);
  if (!validation.ok || validation.value === undefined) throw new Error(`${folder}:1: the fixture manifest is refused: ${JSON.stringify(validation.ok ? [] : validation.findings)}`);
  const store = productStoreFolder(folder, knowledgeRootOf(home));
  const owner = await createTestDatabaseOwner({ store: storeDatabasePath(store), graphContract: withManifestContract(graphContractOf(validation.value.manifest)) });
  try { await publishValidatedManifests(owner, validation.value); }
  finally { await owner.close(); }
  const app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title>\n');
  server = await startPreparedServer({ productHome: home, knowledgeRoot: knowledgeRootOf(home), appFolder: app, port: 0, readDeadlineMs: DEADLINE_MS, log: () => undefined, errorLog: () => undefined });
}, 120_000);

afterAll(async () => {
  await server?.stop();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

const answer = async (path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> => {
  const response = await browserFetch(`${server!.url}/products/${PRODUCT}${path}`, { ...init, headers: { accept: 'application/json', ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }) } });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

const timeout = { status: 504, message: `the problems did not finish within ${String(DEADLINE_MS)} ms; open the page again to read them` };
const code = (body: Record<string, unknown>): unknown => (body['error'] as { code?: unknown } | undefined)?.code;

describe('a Problems read that meets its deadline', () => {
  test('the listing says the timeout instead of a page of no problems', async () => {
    const { status, body } = await answer('/api/problems');
    expect(status).toBe(timeout.status);
    expect(body).toMatchObject({ message: timeout.message });
    expect(code(body)).toBe('TIMEOUT');
    // No counter stands for a listing that was never read.
    expect(body['open']).toBeUndefined();
  }, 120_000);

  test('the sidebar count says the timeout instead of a zero nothing waits behind', async () => {
    const { status, body } = await answer('/api/problems?count=1');
    expect(status).toBe(timeout.status);
    expect(body).toMatchObject({ message: timeout.message });
    expect(code(body)).toBe('TIMEOUT');
    // The sidebar draws no count at all rather than a zero: the listing was never read.
    expect(body['open']).toBeUndefined();
  }, 120_000);

  test('«Не проблема» says the timeout, not that the problem is gone', async () => {
    const { status, body } = await answer('/api/problem-dismiss', { method: 'POST', body: JSON.stringify({ id: 'large-file\u0000code.file:src/a.ts', reason: 'It is one table.' }) });
    expect(status).toBe(timeout.status);
    expect(body['message']).toContain(timeout.message);
    expect(code(body)).toBe('TIMEOUT');
  }, 120_000);

  test('«Создать задачу» says the timeout, not that the problem is not listed', async () => {
    const { status, body } = await answer('/api/problem-task', { method: 'POST', body: JSON.stringify({ id: 'large-file\u0000code.file:src/a.ts' }) });
    expect(status).toBe(timeout.status);
    expect(body['message']).toContain(timeout.message);
    expect(code(body)).toBe('TIMEOUT');
  }, 120_000);
});
