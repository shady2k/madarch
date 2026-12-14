import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';

import { prepareTestProduct } from './prepared-server.js';
import { createDraft } from '../src/product/draft.js';
import { setManifestPublicationState, type ManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { activateGraphProducer } from '../src/graph/producer-binding.js';
import { readKindsAssertions } from '../src/graph/records.js';
import { personBinding } from '../src/graph/system-installation.js';
import { readPublishedManifest, startupBinding } from '../src/graph/manifest-publication.js';
import { claimWork, workView } from '../src/graph/work-queue.js';
import { resolveEntityRef, publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

test('unsigned work CLI is refused and authorized HTTP work shares the product store', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tracker-commands-'));
  const env = gitEnv(SAMPLE_IDENTITY);
  const template = {
    ...starterTemplateOf('everything')!, id: 'tracker-test',
    kinds: ['task', 'native-task', 'feature', 'comment', 'work-reservation', 'work-order-exception', 'person'],
  };
  const draft = createDraft({ home, name: 'work-demo', template: template.id, templates: [template], gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
  const prepare = await prepareTestProduct(draft.folder, home);
  const product = new KnowledgeProduct({ productFolder: draft.folder, storeRoot: knowledgeRootOf(home), env });
  const app = join(home, 'app-test');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html>');
  const server = await startServer({
    productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env, fillProcess: false, log: () => {},
  });
  const url = `${server.url}/products/work-demo`;
  const request = async (method: string, path: string, input?: object, status = 200) => {
    const response = await browserFetch(`${url}/api/${path}`, {
      method,
      ...(input === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }),
    });
    const answer = await response.json();
    expect(response.status, JSON.stringify(answer)).toBe(status);
    return status < 400 ? answer : answer.error;
  };
  const list = (query = '') => request('GET', 'work' + query);
  const show = (id: string, status = 200) => request('GET', `work/${id}`, undefined, status);
  const claim = (id: string, input = {}, status = 201) => request('POST', `work/${id}/reservations`, input, status);
  const setStatus = (id: string, status: string, expected = 200) => request('PATCH', `work/${id}/status`, { status }, expected);
  const release = (id: string) => request('DELETE', `work-reservations/${id}`, {});
  const create = async (title: string, options: { priority?: string; parent?: string; blockers?: string[] } = {}) => {
    const response = await browserFetch(`${url}/api/work`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, words: title, ...options }),
    });
    const answer = await response.json() as { uid: string; values: Record<string, unknown> };
    expect(response.status, JSON.stringify(answer)).toBe(201);
    return answer;
  };
  try {
    const child = Bun.spawn([process.execPath, new URL('../scripts/madarch.ts', import.meta.url).pathname,
      'work', 'list', '--api-url', url, '--json'], { stdout: 'pipe', stderr: 'pipe' });
    const [code, output, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, stderr).toBe(1);
    expect(JSON.parse(output).error).toMatchObject({ code: 'INVALID_TOKEN', message: expect.stringContaining('Sign in') });
    const words = '  Exact request\r\nDetails with ё and trailing space \n';
    const first = await request('POST', 'work', { title: 'Priority task', priority: 'p1', fields: { labels: ['mvp', 'views'] }, words }, 201);
    const next = await create('Dependent', { priority: 'p2', parent: first.uid, blockers: [first.uid] });
    const other = await create('Unrelated', { priority: 'p3' });
    expect(await list(`?status=open&priority=p2&kind=native-task&parent=${first.uid}`)).toMatchObject([{ uid: next.uid }]);
    expect(await list('?ready=true')).toMatchObject([{ uid: first.uid }, { uid: other.uid }]);
    expect((await claim(next.uid, {}, 422)).message).toContain('blocked by');
    expect((await claim(next.uid, { allowBlockers: [other.uid] }, 422)).message).toContain('blocked by');
    expect(await list(`?details=true&parent=${first.uid}`)).toMatchObject([{
      uid: next.uid, blockedBy: [first.uid], createdAt: expect.any(String), updatedAt: expect.any(String),
    }]);
    expect(await list('?details=true&priority=p1')).toMatchObject([{
      uid: first.uid, labels: ['mvp', 'views'], body: words,
    }]);
    expect((await claim(other.uid, {}, 422)).message).toContain('higher-priority');
    expect((await claim(other.uid, { override: 'Expedite' }, 403)).message).toContain('override-work-order');
    expect((await setStatus(first.uid, 'archived', 400)).message).toContain('transition is not declared');
    const { reservationId } = await claim(first.uid);
    expect((await claim(first.uid, {}, 409)).message).toContain('already reserved');
    await setStatus(first.uid, 'blocked');
    await request('POST', `work/${first.uid}/comments`, { text: '  A note\n' }, 201);
    const detail = await show(first.uid);
    expect(detail.values).not.toHaveProperty('$exists');
    expect(detail).toMatchObject({
      uid: first.uid, request: { text: words }, comments: [{ text: '  A note\n', authorName: SAMPLE_IDENTITY.GIT_AUTHOR_NAME }],
      blocks: [{ uid: next.uid }], reservation: { id: reservationId, holderName: SAMPLE_IDENTITY.GIT_AUTHOR_NAME },
    });
    // The words a person wrote are read through the entity's own field, never through a tracker-only root (ALX-3617): the
    // card's declarative template asks `request` of the item like any other declared value, and the fields beside it hold
    // the interpretation.
    expect(await product.graphql({ query: 'query($id: ID!) { entity(id: $id) { label originalRequest clarifications } }', variables: { id: first.uid } })).toMatchObject({
      status: 200, body: { data: { entity: { label: 'Priority task', originalRequest: { text: words }, clarifications: [] } } },
    });
    // A kind no person authored answers no words at all: the guard stands before the history is read, so a person's own
    // page says it holds no request instead of borrowing one.
    const author = (await show(first.uid)).request.author;
    expect(await product.graphql({ query: 'query($id: ID!) { entity(id: $id) { kind originalRequest clarifications } }', variables: { id: author } })).toMatchObject({
      status: 200, body: { data: { entity: { kind: 'person', originalRequest: null, clarifications: [] } } },
    });
    expect(await setStatus(first.uid, 'closed')).toMatchObject({ values: { status: 'closed' } });
    expect(await release(reservationId)).toMatchObject({ released: [first.uid, next.uid].sort() });
    expect(await show(next.uid)).toMatchObject({ ready: true, parentItem: { uid: first.uid }, blockedBy: [{ uid: first.uid }] });
    await setStatus(first.uid, 'open');
    await setStatus(first.uid, 'blocked');
    const exception = await claim(next.uid, { allowBlockers: [first.uid] });
    expect((await claim(next.uid, { allowBlockers: [first.uid] }, 409)).message).toContain('already reserved');
    expect(await release(exception.reservationId)).toMatchObject({ released: [next.uid] });
    expect(await show(next.uid)).toMatchObject({ ready: false, blockedBy: [{ uid: first.uid }] });
    const db = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(draft.folder, knowledgeRootOf(home))), connectOnly: true });
    try {
      await db.transaction('write', async tx => {
        const manifest = await readPublishedManifest(tx);
        if (manifest === undefined) throw new Error(`${draft.folder}:1: missing published catalogue`);
        const { contract } = await startupBinding(tx, graphContractOf(manifest), 'work-cli-fixture');
        await publishGraphDrafts(tx, contract, { removals: [], vertices: ['abcd3400-0000-4000-8000-000000000001', 'abcd3400-0000-4000-8000-000000000002'].map((uid, index) => ({
          kind: 'native-task', uid, key: {}, values: { title: `Prefix fixture ${index}`, status: 'open' }, producer: 'work-cli-fixture', producerVersion: '1',
        })) });
      });
      const manifest = await db.transaction('snapshot', tx => readPublishedManifest(tx));
      if (manifest === undefined) throw new Error(`${draft.folder}:1: missing published catalogue`);
      const contract = graphContractOf(manifest);
      const actor = await personBinding(db, contract, SAMPLE_IDENTITY.GIT_AUTHOR_NAME);
      const rollback = new Error('Roll back the inactive prerequisite fixture');
      const fixture = db.transaction('write', async tx => {
        await activateGraphProducer(tx, contract, actor);
        const blocker = await resolveEntityRef(tx, contract, { kind: 'native-task', key: {}, uid: first.uid });
        // Inspect the retained edge before the deferred graph constraints run.
        await writeAssertion(tx, contract, { sort: 'vertex', kind: 'native-task', subjectId: blocker.id, property: '$exists', operation: 'retract' });
        const [edges] = await readKindsAssertions(tx, [{
          sort: 'edge', kind: 'blocks', fields: [], edgeEndpoints: { direction: 'from', ids: [Number(blocker.id)] },
        }], { contract, currentValues: true });
        expect(edges).toHaveLength(1);

        const view = await workView(tx, manifest, 'work-demo', undefined, true);
        expect(view.items?.find(item => item.uid === next.uid)).toMatchObject({ blockedBy: [] });
        const sameTransaction: DatabaseOwner = { ...db, transaction: async (_kind, work) => await work(tx) };
        await expect(claimWork(sameTransaction, manifest, actor, next.uid, { allowedBlockers: [first.uid] }))
          .rejects.toThrow('is not a prerequisite');
        throw rollback;
      });
      await expect(fixture).rejects.toThrow(rollback);
    } finally { await db.close(); }
    expect((await show('abcd3400', 409)).message).toMatch(/ambiguous prefix: .*0001, .*0002/u);
    expect((await show('abcd3400-0000-4000-8000-000000000003', 404)).message).toContain('entity not found');

    const before = await list();
    const publicationRefusals: ReadonlyArray<readonly [ManifestPublicationState, string]> = [
      [{ status: 'pending' }, 'The catalogue is being published. Please wait.'],
      [{ status: 'failed', message: 'fixture catalogue rejected' }, 'The catalogue could not be published: fixture catalogue rejected'],
    ];
    for (const [state, message] of publicationRefusals) {
      setManifestPublicationState(draft.folder, state);
      const response = await browserFetch(`${url}/api/work`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Refused task', words: '' }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'CATALOGUE_UNAVAILABLE', message: expect.stringContaining(message) } });
      expect(await list()).toEqual(before);
    }
    setManifestPublicationState(draft.folder, { status: 'published' });
    expect(await create('Task after publication')).toMatchObject({
      values: { title: 'Task after publication' },
    });
  } finally {
    setManifestPublicationState(draft.folder, { status: 'published' });
    await server.stop();
    await product.close();
    await prepare();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
