import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { workCommand } from '../src/product/work-cli.js';
import { parseBeadsExport } from '../src/product/beads-export.js';
import { prepareTestProduct } from './prepared-server.js';
import { createDraft } from '../src/product/draft.js';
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

test('work commands share a real product store and refuse invalid or ambiguous work', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tracker-commands-'));
  const env = gitEnv(SAMPLE_IDENTITY);
  const template = {
    ...starterTemplateOf('everything')!, id: 'tracker-test',
    kinds: ['task', 'native-task', 'feature', 'comment', 'external-reference', 'work-reservation', 'work-order-exception', 'person'],
  };
  const draft = createDraft({ home, name: 'work-demo', template: template.id, templates: [template], gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
  const prepare = await prepareTestProduct(draft.folder, home);
  const product = new KnowledgeProduct({ productFolder: draft.folder, storeRoot: knowledgeRootOf(home), env });
  const run = async (args: string[], input = '', expected = 0) => {
    const out: string[] = [];
    const errors: string[] = [];
    const status = await workCommand([...args, '--home', home, '--product', draft.folder, '--json'], {
      product, input: async () => input, readExport: async file => readFileSync(file), output: text => out.push(text), error: text => errors.push(text),
    });
    expect(status, errors.join('\n')).toBe(expected);
    if (expected !== 0) {
      expect(out).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(draft.folder);
      return { error: errors[0] };
    }
    expect(out).toHaveLength(1);
    return JSON.parse(out[0]!);
  };
  try {
    const words = '  Exact request\r\nDetails with ё and trailing space \n';
    const first = await run(['create', '--title', 'Priority task', '--priority', 'p1', '--field', 'labels=["mvp","views"]'], words);
    const next = await run(['create', '--title', 'Dependent', '--priority', 'p2', '--parent', first.uid, '--blocked-by', first.uid]);
    const other = await run(['create', '--title', 'Unrelated', '--priority', 'p3', '--field', 'labels=["mvp","infra"]']);
    // A recorded item without a parent has to name the labels its gates read, where the kind is declared.
    const unlabelled = await run(['create', '--title', 'Unlabelled', '--priority', 'p4'], '', 2);
    expect(unlabelled.error).toContain('madarch/catalog.yaml');
    expect(unlabelled.error).toContain('needs a label for its milestone and its area');
    // A child inherits the labels of the parent it names.
    expect(await run(['list', '--details', '--parent', first.uid])).toMatchObject([{ uid: next.uid, labels: ['mvp', 'views'] }]);
    // The labels of a work item move through the tracker, not through a whole authored edit.
    expect(await run(['label', other.uid, '--add', 'security', '--remove', 'infra'])).toMatchObject({
      labels: ['mvp', 'security'], added: ['security'], removed: ['infra'],
    });
    expect((await run(['list', '--details'])).find((item: { uid: string }) => item.uid === other.uid)).toMatchObject({
      labels: ['mvp', 'security'],
    });
    expect(await run(['list', '--status', 'open', '--priority', 'p2', '--kind', 'native-task', '--parent', first.uid])).toMatchObject([{ uid: next.uid }]);
    expect(await run(['ready'])).toMatchObject([{ uid: first.uid }, { uid: other.uid }]);
    expect((await run(['claim', next.uid], '', 4)).error).toContain('blocked by');
    expect((await run(['claim', next.uid, '--allow-blocker', other.uid], '', 4)).error).toContain('blocked by');
    expect(await run(['list', '--details', '--parent', first.uid])).toMatchObject([{
      uid: next.uid, blockedBy: [first.uid], createdAt: expect.any(String), updatedAt: expect.any(String),
    }]);
    expect(await run(['list', '--details', '--priority', 'p1'])).toMatchObject([{
      uid: first.uid, labels: ['mvp', 'views'], body: words,
    }]);
    expect((await run(['claim', other.uid], '', 4)).error).toContain('higher-priority');
    expect((await run(['claim', other.uid, '--override', 'Expedite'], '', 1)).error).toContain('override-work-order');
    expect((await run(['status', first.uid, 'archived'], '', 2)).error).toContain('transition is not declared');
    const { reservationId } = await run(['claim', first.uid]);
    expect((await run(['claim', first.uid], '', 5)).error).toContain('already reserved');
    await run(['status', first.uid, 'blocked']);
    await run(['comment', first.uid], '  A note\n');
    const detail = await run(['show', first.uid]);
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
    const author = (await run(['show', first.uid])).request.author;
    expect(await product.graphql({ query: 'query($id: ID!) { entity(id: $id) { kind originalRequest clarifications } }', variables: { id: author } })).toMatchObject({
      status: 200, body: { data: { entity: { kind: 'person', originalRequest: null, clarifications: [] } } },
    });
    expect(await run(['close', first.uid])).toMatchObject({ values: { status: 'closed' } });
    expect(await run(['release', reservationId])).toMatchObject({ released: [first.uid, next.uid].sort() });
    expect(await run(['show', next.uid])).toMatchObject({ ready: true, parentItem: { uid: first.uid }, blockedBy: [{ uid: first.uid }] });
    await run(['status', first.uid, 'open']);
    await run(['status', first.uid, 'blocked']);
    const exception = await run(['claim', next.uid, '--allow-blocker', first.uid]);
    expect((await run(['claim', next.uid, '--allow-blocker', first.uid], '', 5)).error).toContain('already reserved');
    expect(await run(['release', exception.reservationId])).toMatchObject({ released: [next.uid] });
    expect(await run(['show', next.uid])).toMatchObject({ ready: false, blockedBy: [{ uid: first.uid }] });
    // A work item keeps the identifier its own tracker gave it: the card opens by that id as it does by the uid.
    const exportFile = join(home, 'work-cli-import.jsonl');
    writeFileSync(exportFile, JSON.stringify({ id: 'madarch-b7d1', title: 'Imported by its own tracker id', status: 'open',
      priority: 2, issue_type: 'task', labels: ['mvp', 'views'], created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z' }) + '\n');
    const report = await product.importBeads(exportFile, parseBeadsExport(readFileSync(exportFile)));
    expect(report.ok).toBe(true);
    const byExternal = await run(['show', 'madarch-b7d1']);
    const byUid = await run(['show', byExternal.uid]);
    expect(byUid.id).toBe(byExternal.id);
    expect(byUid.values.title).toBe('Imported by its own tracker id');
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
    expect((await run(['show', 'abcd3400'], '', 3)).error).toMatch(/ambiguous prefix: .*0001, .*0002/u);
    expect((await run(['show', 'abcd3400-0000-4000-8000-000000000003'], '', 2)).error).toContain('entity not found');
  } finally {
    await product.close();
    await prepare();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
