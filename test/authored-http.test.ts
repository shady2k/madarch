import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../src/server/http.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { createDraft } from '../src/product/draft.js';
import { localOpenBot } from '../src/product/openbot-admin.js';
import { openBotOperations } from '../src/operations/openbot.js';
import { authoredEnv, authoredFixture, recordAuthoredFixtureFill } from './authored-fixture.js';

let work: string;
let server: StartedServer;
let home: string;
let folder: string;
let keyPath: string;
let env: Record<string, string | undefined>;
let closePreparationOwner: (() => Promise<void>) | undefined;
const errors: string[] = [];
const script = new URL('../scripts/madarch.ts', import.meta.url).pathname;

beforeAll(async () => {
  closePreparationOwner = await retainTestStorePreparationOwner();
  work = mkdtempSync(join(tmpdir(), 'authored-http-'));
  home = join(work, 'products');
  keyPath = join(work, 'access', 'openbot.key');
  env = { ...authoredEnv, MADARCH_HOME: work, MADARCH_OPENBOT_KEY_FILE: keyPath };
  writeFileSync(join(work, 'settings.json'), '{"language":"ru"}\n', { mode: 0o600 });
  folder = await authoredFixture(home);
  const other = createDraft({ home, name: 'other', gitEnv: authoredEnv });
  if (other.outcome !== 'created') throw new Error(JSON.stringify(other));
  const app = join(work, 'app');
  mkdirSync(app); writeFileSync(join(app, 'index.html'), '<!doctype html><title>Fixture</title>');
  server = await startServer({ productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env, log: () => {}, errorLog: line => errors.push(line) });
  await graphql('{ allNote(first: 1) { totalCount } }');
  const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))), connectOnly: true });
  try { await recordAuthoredFixtureFill(owner, await readPinnedGraphContract(folder)); }
  finally { await owner.close(); }

}, 60_000);

afterAll(async () => {
  try { await server?.stop(); } finally {
    try { await closePreparationOwner?.(); } finally {
      if (work) rmSync(work, { recursive: true, force: true });
    }
  }
});

function send(body: object, secret?: string, path = '/api/entities', method = 'POST', route = 'authored') {
  return fetch(`${server.url}/products/${route}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }) },
    body: JSON.stringify(body),
  });
}

async function cli(...args: string[]) {
  const child = Bun.spawn([process.execPath, script, ...args, '--json'], { env, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
}

async function administer(id: 'openbot.issue' | 'openbot.revoke', input: object) {
  return openBotOperations.find(entry => entry.id === id)!.dispatch(
    { audience: 'local', permissions: ['local'], localOpenBot: localOpenBot(undefined, env) }, input,
  );
}

async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${server.url}/products/authored/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await response.json() as { data: T; errors?: unknown };
  expect(result.errors, JSON.stringify(result.errors)).toBeUndefined();
  return result.data;
}

const scenario = (identifier: string) => ({ kind: 'doc.use-case', values: { identifier, name: 'Describe the user journey' } });
const step = (order: number, parent?: string) => ({
  kind: 'use-case-step', values: { order, action: `Do step ${order}` },
  ...(parent === undefined ? {} : { keyEdges: { 'use-case-step-use-case': parent } }),
});

test('network entity creation requires a verified credential', async () => {
  for (const key of [undefined, 'unrecognized']) {
    const response = await send(scenario('UC-0'), key);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
  }
  const list = await fetch(`${server.url}/products/authored/api/entities?kind=doc.use-case`);
  expect((await list.json()).entities).toEqual([]);
});

test('the local key grants only scenario creation and steps on the delegated agent’s own scenarios', async () => {
  const local = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env });
  try {
    await expect(local.issueOpenBot()).rejects.toThrow('--owner-name');
  } finally { await local.close(); }

  const issued = await administer('openbot.issue', { folder, ownerName: 'Fixture Owner' });
  expect(issued.isError, JSON.stringify(issued.answer)).toBe(false);
  const secret = readFileSync(keyPath, 'utf8').trimEnd();
  const issueAnswer = issued.answer as { path: string; fingerprint: string };
  expect(issueAnswer.path).toBe(keyPath);
  expect(issueAnswer.fingerprint).toHaveLength(64);
  expect(JSON.stringify(issueAnswer).includes(secret)).toBe(false);
  expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  expect(statSync(join(work, 'access')).mode & 0o777).toBe(0o700);
  expect(readFileSync(join(work, 'settings.json'), 'utf8').includes(secret)).toBe(false);
  expect(JSON.parse(readFileSync(join(work, 'settings.json'), 'utf8'))).toMatchObject({ language: 'ru', ownerName: 'Fixture Owner' });

  const replacement = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env });
  try {
    await expect(replacement.issueOpenBot()).rejects.toMatchObject({ code: 'EEXIST' });
  } finally { await replacement.close(); }
  expect(readFileSync(keyPath, 'utf8').trimEnd() === secret).toBe(true);

  expect((await send(scenario('UC-0'), secret, '/api/entities', 'POST', 'other')).status).toBe(403);
  expect((await send({ ...scenario('UC-0'), author: 'Impersonated author' }, secret)).status).toBe(400);
  expect((await send({ kind: 'note', values: { title: 'Forbidden kind' } }, secret)).status).toBe(403);
  const created = await cli('entity', 'create', 'doc.use-case', '--field', 'identifier=UC-1', '--field', 'name=First scenario',
    '--api-url', `${server.url}/products/authored`);
  expect(created.code, created.stderr).toBe(0);
  const first = JSON.parse(created.stdout) as { entity: { uid: string }; author: { id: string; label: string }; initiator: { id: string; label: string } };
  expect(first).toMatchObject({ author: { label: 'OpenBot' }, initiator: { label: 'Fixture Owner' } });
  expect(first.author.id).not.toBe(first.initiator.id);

  const second = await send(scenario('UC-2'), secret);
  expect(second.status, await second.clone().text()).toBe(201);
  const secondUid = (await second.json()).entity.uid as string;
  for (const method of ['PATCH', 'DELETE']) {
    expect((await send({ kind: 'doc.use-case' }, secret, `/api/entities/${first.entity.uid}`, method)).status).toBe(403);
  }
  expect((await send({}, secret, '/api/entities:import')).status).toBe(403);
  expect((await send({}, secret, '/api/work')).status).toBe(403);
  expect((await send(step(4), secret)).status).toBe(400);
  expect((await send(step(4, crypto.randomUUID()), secret)).status).toBe(404);

  const localAuthor = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env });
  try {
    const foreign = await localAuthor.authored('create', 'doc.use-case', { values: scenario('UC-3').values });
    expect((await send(step(4, foreign.entity!.uid), secret)).status).toBe(403);
  } finally { await localAuthor.close(); }

  for (const order of [3, 1, 2]) {
    const answer = await send(step(order, first.entity.uid), secret);
    expect(answer.status, await answer.clone().text()).toBe(201);
  }
  expect((await send(step(1, secondUid), secret)).status).toBe(201);
  expect((await send(step(1, first.entity.uid), secret)).status).toBe(409);

  const children = (id: string) => graphql<{ related: { edges: { node: { order: number } }[] } }>(`query ($id: ID!) {
    related(id: $id, edge: "use-case-step-use-case", inverse: true, kinds: ["use-case-step"], orderBy: [{field: "order"}], first: 10) {
      edges { node { ... on KindUseCaseStep { order } } }
    }
  }`, { id });
  expect((await children(first.entity.uid)).related.edges.map(edge => edge.node.order)).toEqual([1, 2, 3]);
  expect((await children(secondUid)).related.edges.map(edge => edge.node.order)).toEqual([1]);
  const count = await graphql<{ allUseCaseStep: { totalCount: number } }>('{ allUseCaseStep(first: 1) { totalCount } }');
  expect(count.allUseCaseStep.totalCount).toBe(4);

  const revoked = await administer('openbot.revoke', { fingerprint: issueAnswer.fingerprint });
  expect(revoked).toMatchObject({ isError: false, answer: { revoked: true } });
  expect((await send(scenario('UC-4'), secret)).status).toBe(401);
  expect((await send(step(4, first.entity.uid), secret)).status).toBe(401);
  const history = await graphql(`query ($id: ID!) {
    entity(id: $id) { details { name assertions { selected author { id label } initiator { id label } } } }
  }`, { id: first.entity.uid });
  expect(history).toMatchObject({ entity: { details: expect.arrayContaining([
    { name: 'name', assertions: [{ selected: true, author: first.author, initiator: first.initiator }] },
  ]) } });
  expect(errors.some(line => line.includes(secret))).toBe(false);
}, 60_000);

test('the local entity service retains generic key edges and conditional revision checks', async () => {
  const local = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env });
  try {
    const first = (await local.authored('create', 'notebook', { values: { name: 'First notebook' } })).entity!;
    const second = (await local.authored('create', 'notebook', { values: { name: 'Second notebook' } })).entity!;
    const entry = (notebook: string) => local.authored('create', 'entry', { values: { order: 1, action: 'Start' }, keyEdges: { notebook } });
    const one = (await entry(first.uid)).entity!;
    expect((await entry(second.uid)).entity?.uid).not.toBe(one.uid);
    await expect(entry(first.uid)).rejects.toMatchObject({ status: 409 });
    await expect(entry(crypto.randomUUID())).rejects.toMatchObject({ status: 404 });

    const note = (await local.authored('create', 'note', { values: { title: 'Original', count: 1 } })).entity!;
    await local.authored('update', 'note', { uid: note.uid, values: { title: 'Changed' } });
    const changed = (await local.authored('update', 'note', {
      uid: note.uid, values: { count: 2 }, ifRevision: note.revision,
    })).entity!;
    expect(changed.values).toEqual({ title: 'Changed', count: 2 });
    await expect(local.authored('update', 'note', { uid: note.uid, values: { title: 'Stale' }, ifRevision: note.revision }))
      .rejects.toMatchObject({ status: 412, conflict: { field: 'title', current: 'Changed' } });
    await expect(local.authored('delete', 'note', { uid: note.uid, ifRevision: note.revision })).rejects.toMatchObject({ status: 412 });
    await local.authored('delete', 'note', { uid: note.uid, ifRevision: changed.revision });
    expect((await local.authored('list', 'note')).entities).toEqual([]);
  } finally { await local.close(); }
}, 30_000);
