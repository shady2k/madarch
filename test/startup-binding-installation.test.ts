import { expect, test } from 'bun:test';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts, requireWriteCapability, writeAssertion } from '../src/graph/write.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publicationReadSelector } from '../src/graph/publication-contract.js';
import { runningVersion } from '../src/product/version.js';
import { newUid } from '../src/graph/uid.js';
import { byCodePoint } from '../src/model/order.js';
import type { SqlExecutor } from '../src/sql-driver.js';
import { createTestDatabaseOwner } from './test-database.js';

test('unchanged engine installation adds no assertion-operation edges on repeated startup', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const startup = async () => await owner.transaction('write', async tx => {
      let queries = 0;
      const measured: SqlExecutor = { query: async (sql, values) => { queries++; return await tx.query(sql, values); } };
      const result = await startupBinding(measured, EMPTY_CONTRACT, 'installation-check');
      return { ...result, queries };
    });
    const count = async (source: string) => await owner.transaction('snapshot', async tx => Number((await tx.query<{ count: string }>(`
      SELECT count(*)::text AS count FROM edge operation
      JOIN entity ok ON ok.id=operation.entity_id AND ok.name='system.assertion-operation'
      JOIN edge subject ON subject.from_node=operation.from_node
      JOIN entity sk ON sk.id=subject.entity_id AND sk.name='system.assertion-subject'
      JOIN node source ON source.id=subject.to_node WHERE source.uid=$1::uuid`, [source])).rows[0]!.count));
    const first = await startup();
    const before = await count(first.binding.sourceUid);
    const second = await startup();
    const afterSecond = await count(first.binding.sourceUid);
    const third = await startup();
    console.log(JSON.stringify({ startupQueries: [first.queries, second.queries, third.queries], installationEdges: [before, afterSecond, await count(first.binding.sourceUid)] }));
    expect(second.binding.sourceUid).toBe(first.binding.sourceUid);
    expect(third.binding.sourceUid).toBe(first.binding.sourceUid);
    expect(afterSecond).toBe(before);
    expect(await count(first.binding.sourceUid)).toBe(before);
    await owner.transaction('write', async tx => {
      let borrowedQueries = 0;
      const measured: SqlExecutor = { query: async (sql, values) => { borrowedQueries++; return await tx.query(sql, values); } };
      const borrowed = await startupBinding(measured, EMPTY_CONTRACT, 'installation-check', undefined, first.binding.operationUid);
      console.log(JSON.stringify({ borrowedStartupQueries: borrowedQueries }));
      expect(borrowed.binding.operationUid).toBe(first.binding.operationUid);
      expect(requireWriteCapability(measured).operationUid).toBe(first.binding.operationUid);
      const subject = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [first.binding.sourceUid])).rows[0]!;
      for (const property of ['version', 'label']) await writeAssertion(measured, borrowed.contract, {
        sort: 'vertex', kind: 'plugin', subjectId: subject.id, property, operation: 'assert', value: 'outdated',
      });
    });
    const changed = await count(first.binding.sourceUid);
    await startup();
    expect(await count(first.binding.sourceUid)).toBe(changed + 2);
    await owner.transaction('snapshot', async tx => {
      const records = await readKindAssertions(tx, 'vertex', 'plugin', ['version', 'label'], await publicationReadSelector(tx, first.contract));
      const plugin = records.find(record => record.uid === first.binding.sourceUid)!;
      expect(plugin.values['version']).toBe(runningVersion());
      expect(plugin.values['label']).toBe('installation-check');
    });
  } finally { await owner.close(); }
});


test('rolled-back borrowed installation leaves no identities or metadata cached', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const host = await owner.transaction('write', async tx => await startupBinding(tx, EMPTY_CONTRACT, 'rollback-host'));
    const counts = async () => await owner.transaction('snapshot', async tx =>
      (await tx.query('SELECT (SELECT count(*) FROM node)::text AS nodes,(SELECT count(*) FROM edge)::text AS edges,(SELECT count(*) FROM assertion)::text AS assertions')).rows[0]);
    const before = await counts();
    let rolledBackSource: string | undefined;
    await expect(owner.transaction('write', async tx => {
      const installed = await startupBinding(tx, EMPTY_CONTRACT, 'rollback-installation', undefined, host.binding.operationUid);
      rolledBackSource = installed.binding.sourceUid;
      throw new Error('injected installation rollback');
    })).rejects.toThrow('injected installation rollback');
    expect(await counts()).toEqual(before);
    const retried = await owner.transaction('write', async tx => await startupBinding(tx, EMPTY_CONTRACT, 'rollback-installation', undefined, host.binding.operationUid));
    expect(retried.binding.sourceUid).not.toBe(rolledBackSource);
    await owner.transaction('snapshot', async tx => {
      const records = await readKindAssertions(tx, 'vertex', 'plugin', ['installation', 'scope', 'version', 'label'], await publicationReadSelector(tx, retried.contract));
      const installed = records.filter(record => record.values['installation'] === JSON.stringify(['system-engine', 'rollback-installation']));
      expect(installed).toHaveLength(1);
      expect(installed[0]!.uid).toBe(retried.binding.sourceUid);
      expect(installed[0]!.values).toMatchObject({ scope: host.binding.productUid, version: runningVersion(), label: 'rollback-installation' });
    });
  } finally { await owner.close(); }
});

test('engine discovery excludes expired and retracted installations and refuses a live duplicate with either grant', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const name = 'disk';
  const installation = JSON.stringify(['system-engine', name]);
  try {
    const { binding: original } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, name));
    const expired = newUid(), revoked = newUid(), duplicate = newUid();
    const references = { kind: 'plugin', key: {}, values: { installation, scope: original.productUid }, producer: name, producerVersion: '1' };
    await owner.transaction('write', async tx => {
      const { contract } = await startupBinding(tx, EMPTY_CONTRACT, name);
      await publishGraphDrafts(tx, contract, { vertices: [
        { ...references, uid: expired, validFrom: '1990-01-01T00:00:00.000Z', validTo: '1991-01-01T00:00:00.000Z' },
        { ...references, uid: revoked },
      ], removals: [] });
      const { rows: [node] } = await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [revoked]);
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'plugin', subjectId: node!.id, property: 'installation', operation: 'retract' });
    });
    for (const grant of [undefined, [] as const]) {
      const { binding } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, name, grant));
      expect(binding.sourceUid).toBe(original.sourceUid);
    }
    await owner.transaction('write', async tx => {
      const { contract } = await startupBinding(tx, EMPTY_CONTRACT, name);
      await publishGraphDrafts(tx, contract, { vertices: [{ ...references, uid: duplicate }], removals: [] });
    });
    const uids = [original.sourceUid, duplicate].sort(byCodePoint).join(', ');
    for (const grant of [undefined, [{ kind: 'plugin', properties: [], assert: false, retractOwn: false }]]) {
      await expect(owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, name, grant)))
        .rejects.toThrow(`ambiguous installed engine plugin ${name} for product ${original.productUid}: ${uids}`);
    }
  } finally { await owner.close(); }
});

test('engine startups reuse one immutable prepared contract without caching installation state',async()=>{
 const owner=await createTestDatabaseOwner();
 try{
  const first=await owner.transaction('write',tx=>startupBinding(tx,EMPTY_CONTRACT,'prepared-first'));
  const second=await owner.transaction('write',tx=>startupBinding(tx,EMPTY_CONTRACT,'prepared-second'));
  expect(second.contract).toBe(first.contract);
  expect(Object.isFrozen(second.contract)).toBe(true);
  expect(second.binding.sourceUid).not.toBe(first.binding.sourceUid);
  expect(second.binding.operationUid).not.toBe(first.binding.operationUid);
 }finally{await owner.close();}
},30_000);
