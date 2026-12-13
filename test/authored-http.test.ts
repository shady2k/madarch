import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../src/server/http.js';
import { activateTestProduct, retainTestStorePreparationOwner } from './prepared-server.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { knowledgeRootOf } from '../src/product/store.js';
import { authoredEnv, authoredFixture } from './authored-fixture.js';

let work: string;
let server: StartedServer;
let base: string;
let home: string;
let folder: string;
let closePreparationOwner: (() => Promise<void>) | undefined;
const errors: string[] = [];

beforeAll(async () => {
  closePreparationOwner = await retainTestStorePreparationOwner();
  work = mkdtempSync(join(tmpdir(), 'authored-http-'));
  home = join(work, 'products');
  folder = await authoredFixture(home);
  const empty = await authoredFixture(home, 'empty', false);
  await activateTestProduct(folder, home);
  await activateTestProduct(empty, home);
  const app = join(work, 'app');
  mkdirSync(app); writeFileSync(join(app, 'index.html'), '<!doctype html><title>Fixture</title>');
  server = await startServer({ productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env: authoredEnv, log: () => {}, errorLog: (line) => errors.push(line) });
  base = `${server.url}/products/authored/api/entities`;
}, 60_000);

afterAll(async () => {
  try { await server?.stop(); } finally {
    try { await closePreparationOwner?.(); } finally {
      if (work) rmSync(work, { recursive: true, force: true });
    }
  }
});

const send = (method: string, body: object, uid = '') => fetch(base + (uid ? `/${encodeURIComponent(uid)}` : ''), { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'note', ...body }) });

/** One GraphQL operation against the product, as a page or an agent reads the entity back. */
const graphql = async (query: string, variables: Record<string, unknown> = {}): Promise<{ data?: Record<string, any>; errors?: unknown }> => {
  const response = await fetch(`${server.url}/products/authored/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  expect(response.status).toBe(200);
  return await response.json() as { data?: Record<string, any>; errors?: unknown };
};

/** The one authored entity the product's kind holds, by uid, as the graph states it. */
const readNote = async (uid: string): Promise<{ id: string; revision: string; title: string; count: number | null } | null> => {
  const answer = await graphql(`query ($id: ID!) { entity(id: $id) { id revision ... on KindNote { title count } } }`, { id: uid });
  expect(answer.errors, JSON.stringify(answer.errors)).toBeUndefined();
  return answer.data!['entity'] as { id: string; revision: string; title: string; count: number | null } | null;
};

test('declared key edges scope identities and the parent page reads its own children in order', async () => {
  async function create(body: object) {
    const response = await send('POST', body);
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json()).entity.uid as string;
  }
  const first = await create({ kind: 'notebook', values: { name: 'First notebook' } });
  const second = await create({ kind: 'notebook', values: { name: 'Second notebook' } });
  const entry = (order: number, action: string) => ({ kind: 'entry', values: { order, action } });
  const attach = (notebook: string, order: number, action: string) => ({ ...entry(order, action), keyEdges: { notebook } });
  await create(attach(first, 3, 'third'));
  const one = await create(attach(first, 1, 'first'));
  await create(attach(first, 2, 'second'));
  expect(await create(attach(second, 1, 'other first'))).not.toBe(one);
  expect((await send('POST', attach(first, 1, 'first'))).status).toBe(409);
  expect((await send('POST', entry(4, 'orphan'))).status).toBe(400);
  expect((await send('POST', attach(crypto.randomUUID(), 4, 'missing parent'))).status).toBe(404);
  expect((await send('POST', attach(one, 4, 'wrong parent kind'))).status).toBe(400);
  const children = async (id: string) => {
    const answer = await graphql(`query ($id: ID!) {
      related(id: $id, edge: "entry-notebook", inverse: true, kinds: ["entry"], orderBy: [{field: "order"}], first: 10) {
        edges { node { ... on KindEntry { order action } } }
      }
    }`, { id });
    expect(answer.errors, JSON.stringify(answer.errors)).toBeUndefined();
    return answer.data?.['related'].edges.map((edge: { node: unknown }) => edge.node);
  };
  expect(await children(first)).toEqual([{ order: 1, action: 'first' }, { order: 2, action: 'second' }, { order: 3, action: 'third' }]);
  expect(await children(second)).toEqual([{ order: 1, action: 'other first' }]);
  expect((await (await fetch(`${base}?kind=entry`)).json()).entities).toHaveLength(4);
});

test('the authored entity is created, updated and deleted through the command API, and read through GraphQL', async () => {
  const invalid = await send('POST', { values: { title: 3 } });
  expect(invalid.status, JSON.stringify({ body: await invalid.clone().text(), errors })).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/values/title' } });
  const created = await send('POST', { values: { title: 'A person said this', count: 1 }, words: '  exact words\r\n' });
  expect(created.status).toBe(201);
  const made = await created.json() as { entity: { uid: string; id: string; revision: string } };
  expect(made.entity.id).toStartWith('authored-');
  expect(created.headers.get('etag')).toBe(`"${made.entity.revision}"`);
  expect(await (await fetch(`${base}?kind=note`)).json()).toMatchObject({ entities: [{ uid: made.entity.uid }] });
  expect(await readNote(made.entity.uid)).toMatchObject({ id: made.entity.uid, revision: made.entity.revision, title: 'A person said this', count: 1 });
  expect(await graphql('{ navigation { kinds { kind authored } } catalogueEntity(name: "note") { revision fields { name type nullable } } }')).toMatchObject({
    data: {
      navigation: { kinds: expect.arrayContaining([{ kind: 'note', authored: true }]) },
      catalogueEntity: { revision: null, fields: expect.arrayContaining([{ name: 'title', type: 'text', nullable: false }, { name: 'count', type: 'integer', nullable: true }]) },
    },
  });
  expect((await fetch(`${server.url}/products/authored/api/status`)).status).toBe(200);
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env: authoredEnv });
  try { expect(await product.reset()).toMatchObject({ ok: false, message: expect.stringContaining('person-authored history') }); } finally { await product.close(); }
  const changed = await send('PATCH', { values: { count: 2 } }, made.entity.uid);
  expect(changed.status).toBe(200);
  const updated = await changed.json() as { entity: { revision: string; values: unknown } };
  expect(updated).toMatchObject({ entity: { values: { title: 'A person said this', count: 2 } } });
  expect(await readNote(made.entity.uid)).toMatchObject({ revision: updated.entity.revision });
  const foreign = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{"values":{"title":"No"}}' });
  expect(foreign.status).toBe(403);
  expect((await send('DELETE', {}, made.entity.uid)).status).toBe(200);
  expect(await readNote(made.entity.uid)).toBeNull();
  const listed = await graphql('{ allNote(first: 10) { totalCount } }');
  expect(listed.data!['allNote'].totalCount).toBe(0);
}, 30_000);

test('before first permitted fill the newcomer is told what to press and no entity is created', async () => {
  const response = await fetch(`${server.url}/products/empty/api/entities`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"note","values":{"title":"No fill"}}' });
  expect(response.status).toBe(409);
  expect(JSON.stringify(await response.json())).toContain('press Fill first');
});

test('conditional HTTP edits preserve intervening fields and report conflicts with the current author', async () => {
  const madeResponse = await send('POST', { values: { title: 'Alice title', count: 1 } });
  const made = await madeResponse.json() as { entity: { uid: string; revision: string } };
  const etag = `"${made.entity.revision}"`;
  const bob = await send('PATCH', { values: { title: 'Bob title' } }, made.entity.uid);
  expect(bob.status).toBe(200);
  const people = await graphql('{ allPerson(first: 10) { edges { node { id } } } }');
  expect(people.errors, JSON.stringify(people.errors)).toBeUndefined();
  const principals = people.data!['allPerson'].edges as { node: { id: string } }[];
  expect(principals).toHaveLength(1);
  const authenticatedPersonUid = principals[0]!.node.id;
  const patch = (values: Record<string, unknown>) => fetch(`${base}/${made.entity.uid}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', 'if-match': etag }, body: JSON.stringify({ kind: 'note', values }),
  });
  const unrelated = await patch({ count: 2 });
  expect(unrelated.status).toBe(200);
  expect(await unrelated.json()).toMatchObject({ entity: { values: { title: 'Bob title', count: 2 } } });
  const conflict = await patch({ title: 'Alice stale title' });
  expect(conflict.status).toBe(412);
  expect(await conflict.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT', path: '/values/title', message: expect.stringMatching(/^field "title": changed since revision/u), conflict: { field: 'title', current: 'Bob title', author: authenticatedPersonUid } } });
  await send('DELETE', {}, made.entity.uid);
}, 30_000);

test('conditional HTTP deletes refuse stale and invalid If-Match revisions before removing an entity', async () => {
  const made = await (await send('POST', { values: { title: 'Delete baseline', count: 1 } })).json() as { entity: { uid: string; revision: string } };
  const other = await (await send('POST', { values: { title: 'Other entity' } })).json() as { entity: { uid: string; revision: string } };
  const changed = await (await send('PATCH', { values: { count: 2 } }, made.entity.uid)).json() as { entity: { revision: string } };
  const remove = (revision: string) => fetch(`${base}/${made.entity.uid}`, {
    method: 'DELETE', headers: { 'content-type': 'application/json', 'if-match': `"${revision}"` }, body: '{"kind":"note"}',
  });
  expect((await remove('invalid')).status).toBe(400);
  for (const revision of [made.entity.revision, '0', other.entity.revision]) {
    expect((await remove(revision)).status).toBe(412);
    expect(await readNote(made.entity.uid)).toMatchObject({ id: made.entity.uid, title: 'Delete baseline', count: 2 });
  }
  expect((await remove(changed.entity.revision)).status).toBe(200);
  expect(await readNote(made.entity.uid)).toBeNull();
  expect((await send('DELETE', {}, other.entity.uid)).status).toBe(200);
}, 30_000);
