import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { readPublishedManifest, startupBinding } from '../src/graph/manifest-publication.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { createDraft } from '../src/product/draft.js';
import { storeDatabasePath } from '../src/product/store.js';
import { withStorePreparationOwner } from '../src/product/store-preparation.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

test('the everything starter exposes native work through KnowledgeProduct.workQueue()', () => withStorePreparationOwner(async () => {
  const root = mkdtempSync(join(tmpdir(), 'starter-work-queue-'));
  const env = gitEnv(SAMPLE_IDENTITY);
  let product: KnowledgeProduct | undefined;
  let db: DatabaseOwner | undefined;
  try {
    const draft = createDraft({ home: root, name: 'work-queue', template: 'everything', gitEnv: env });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    product = new KnowledgeProduct({ productFolder: draft.folder, storeRoot: join(root, 'stores'), env });
    const queue = await product.workQueue();
    expect(await queue.ready()).toEqual([]);
    const { store } = await product.readDescriptor(false);
    if (store === undefined) throw new Error(`${draft.folder}:1: the open product has no store descriptor`);
    db = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
    const uid = newUid();
    await db.transaction('write', async tx => {
      const published = await readPublishedManifest(tx);
      if (published === undefined) throw new Error(`${draft.folder}:1: expected the published everything manifest`);
      const { contract } = await startupBinding(tx, graphContractOf(published), 'work-queue-fixture');
      await publishGraphDrafts(tx, contract, {
        vertices: [{ kind: 'native-task', uid, key: {}, values: { title: 'An actionable task', status: 'open', priority: 'p1' },
          producer: 'work-queue-fixture', producerVersion: '1' }],
        removals: [],
      });
    });

    const actor = await queue.bindLocalPerson();
    await expect(queue.claim(actor, uid, { overrideReason: 'Ungrantable owner exception' })).rejects.toThrow('override-work-order');
    expect(await queue.ready()).toMatchObject([{ uid, kind: 'native-task', effectivePriority: 'p1' }]);
    const claim = await queue.claim(actor, uid);
    expect(await queue.ready()).toEqual([]);
    expect(await queue.release(actor, claim.reservationId)).toEqual([uid]);
    expect(await queue.ready()).toMatchObject([{ uid, kind: 'native-task' }]);
  } finally {
    await db?.close();
    await product?.close();
    rmSync(root, { recursive: true, force: true });
  }
}), 120_000);
