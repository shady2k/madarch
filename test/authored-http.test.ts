import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { requestStoreReset } from '../src/product/store-preparation.js';
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type StartedServer } from '../src/server/http.js';
import { activateTestProduct, retainTestStorePreparationOwner } from './prepared-server.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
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

const send = (method: string, body: object, uid = '') => browserFetch(base + (uid ? `/${encodeURIComponent(uid)}` : ''), { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'note', ...body }) });

/** One GraphQL operation against the product, as a page or an agent reads the entity back. */
const graphql = async (query: string, variables: Record<string, unknown> = {}): Promise<{ data?: Record<string, any>; errors?: unknown }> => {
  const response = await browserFetch(`${server.url}/products/authored/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  expect(response.status).toBe(200);
  return await response.json() as { data?: Record<string, any>; errors?: unknown };
};

/** The one authored entity the product's kind holds, by uid, as the graph states it. */
const readNote = async (uid: string): Promise<{ id: string; revision: string; title: string; count: number | null } | null> => {
  const answer = await graphql(`query ($id: ID!) { entity(id: $id) { id revision ... on KindNote { title count } } }`, { id: uid });
  expect(answer.errors, JSON.stringify(answer.errors)).toBeUndefined();
  return answer.data!['entity'] as { id: string; revision: string; title: string; count: number | null } | null;
};

test('the authored entity is created, updated and deleted through the command API, and read through GraphQL', async () => {
  const invalid = await send('POST', { values: { title: 3 } });
  expect(invalid.status, JSON.stringify({ body: await invalid.clone().text(), errors })).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/values/title' } });
  const created = await send('POST', { values: { title: 'A person said this', count: 1 }, words: '  exact words\r\n' });
  expect(created.status).toBe(201);
  const made = await created.json() as { entity: { uid: string; id: string; revision: string } };
  expect(made.entity.id).toStartWith('authored-');
  expect(created.headers.get('etag')).toBe(`"${made.entity.revision}"`);
  expect(await (await browserFetch(`${base}?kind=note`)).json()).toMatchObject({ entities: [{ uid: made.entity.uid }] });
  expect(await readNote(made.entity.uid)).toMatchObject({ id: made.entity.uid, revision: made.entity.revision, title: 'A person said this', count: 1 });
  expect(await graphql('{ navigation { kinds { kind authored } } catalogueEntity(name: "note") { revision fields { name type nullable } } }')).toMatchObject({
    data: {
      navigation: { kinds: expect.arrayContaining([{ kind: 'note', authored: true }]) },
      catalogueEntity: { revision: null, fields: expect.arrayContaining([{ name: 'title', type: 'text', nullable: false }, { name: 'count', type: 'integer', nullable: true }]) },
    },
  });
  expect((await browserFetch(`${server.url}/products/authored/api/status`)).status).toBe(200);
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home), env: authoredEnv });
  try { expect(await product.reset()).toMatchObject({ ok: false, message: expect.stringContaining('person-authored history') }); } finally { await product.close(); }
  const changed = await send('PATCH', { values: { count: 2 } }, made.entity.uid);
  expect(changed.status).toBe(200);
  const updated = await changed.json() as { entity: { revision: string; values: unknown } };
  expect(updated).toMatchObject({ entity: { values: { title: 'A person said this', count: 2 } } });
  expect(await readNote(made.entity.uid)).toMatchObject({ revision: updated.entity.revision });
  const foreign = await browserFetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{"values":{"title":"No"}}' });
  expect(foreign.status).toBe(403);
  expect((await send('DELETE', {}, made.entity.uid)).status).toBe(200);
  expect(await readNote(made.entity.uid)).toBeNull();
  const listed = await graphql('{ allNote(first: 10) { totalCount } }');
  expect(listed.data!['allNote'].totalCount).toBe(0);
}, 30_000);

test('local sign-in permits authoring before the first fill', async () => {
  const path = `${server.url}/products/empty/api/entities`;
  const request = {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"kind":"note","values":{"title":"Authored before fill"}}',
  };
  expect((await fetch(path, request)).status).toBe(401);
  expect(await (await browserFetch(`${path}?kind=note`)).json()).toMatchObject({ entities: [] });
  const response = await browserFetch(path, request);
  expect(response.status, await response.clone().text()).toBe(201);
  const made = await response.json() as { entity: { uid: string } };
  expect(await (await browserFetch(`${path}?kind=note`)).json()).toMatchObject({ entities: [{ uid: made.entity.uid }] });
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
  const patch = (values: Record<string, unknown>) => browserFetch(`${base}/${made.entity.uid}`, {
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
  const remove = (revision: string) => browserFetch(`${base}/${made.entity.uid}`, {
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

test('the operation checks its action and declared kind, and existing authoring records verified delegation', async () => {
  const product = `${server.url}/products/authored`;
  const grant = await browserFetch(product + '/api/access-tokens', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      name: 'Editor script', productScope: 'current', actions: ['read', 'create', 'update', 'delete'],
      kinds: ['note'], expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  });
  expect(grant.status, await grant.clone().text()).toBe(201);
  const { token, access } = await grant.json();
  const call = (url: string, method: string, body: object) => fetch(url, {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const blocked = await call(base, 'POST', { kind: 'other', values: { title: 'Denied' } });
  expect(blocked.status).toBe(403);
  expect(await call(product + '/graphql', 'POST', { query: '{ __typename }' }).then(response => response.status)).toBe(403);

  const initial = await send('POST', { values: { title: 'Original' } });
  expect(initial.status, await initial.clone().text()).toBe(201);
  const original = await initial.json();
  const target = base + '/' + original.entity.uid;
  const [edit, independent] = await Promise.all([
    call(target, 'PATCH', { kind: 'note', values: { title: 'Extended' } }),
    call(base, 'POST', { kind: 'note', values: { title: 'Independent' } }),
  ]);
  expect(edit.status, await edit.clone().text()).toBe(200);
  expect(independent.status, await independent.clone().text()).toBe(201);
  const edited = await edit.json();
  expect(edited.delegation).toEqual({ id: access.id, client: 'Editor script', delegatedBy: access.delegatedBy, confirmedBy: 'delegated-token' });
  expect(edited.author).toEqual(original.author);
  expect(edited.entity.assertions.map((row: { id: string }) => row.id)).toEqual(
    expect.arrayContaining(original.entity.assertions.map((row: { id: string }) => row.id)),
  );
  expect(edited.entity.values.title).toBe('Extended');
  const history = await graphql(
    'query ($id: ID!) { entity(id: $id) { details { name assertions { selected delegation { client confirmedBy } } } } }',
    { id: original.entity.uid },
  );
  expect(history).toMatchObject({ data: { entity: { details: expect.arrayContaining([
    { name: 'title', assertions: expect.arrayContaining([
      { selected: true, delegation: { client: 'Editor script', confirmedBy: 'delegated-token' } },
      { selected: false, delegation: null },
    ]) },
  ]) } } });

  expect(await call(target, 'DELETE', { kind: 'note' }).then(response => response.status)).toBe(200);
});

test('resetting the product graph leaves its delegated grant in the installation database', async () => {
  const resettable = await authoredFixture(home, 'resettable', false);
  await activateTestProduct(resettable, home);
  const product = server.url + '/products/resettable';
  const created = await browserFetch(product + '/api/access-tokens', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      name: 'Read script', productScope: 'current', actions: ['read'],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  });
  expect(created.status).toBe(201);
  const { token, access } = await created.json();
  const read = () => fetch(product + '/api/product', { headers: { authorization: 'Bearer ' + token } });
  expect((await read()).status).toBe(200);
  const store = storeDatabasePath(productStoreFolder(resettable, knowledgeRootOf(home)));
  await requestStoreReset(store, EMPTY_CONTRACT);
  const graph = await createDatabaseOwner({ store, connectOnly: true });
  try {
    const { rows } = await graph.run(tx => tx.query("SELECT to_regclass('public.auth_delegated_tokens') AS access"));
    expect(rows).toEqual([{ access: null }]);
  } finally { await graph.close(); }

  expect((await read()).status).toBe(200);
  const listed = await browserFetch(product + '/api/access-tokens');
  expect((await listed.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ id: access.id })]));
}, 60_000);
