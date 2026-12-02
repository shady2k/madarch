import { expect, test } from 'bun:test';
import { EMPTY_CONTRACT, generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { readKindAssertions } from '../src/graph/records.js';
import { registerSystemSource } from '../src/graph/system-installation.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts, resolveEntityRef, resolveEntityRefs } from '../src/graph/write.js';
import { byCodePoint } from '../src/model/order.js';
import type { SqlExecutor } from '../src/sql-driver.js';
import { createTestDatabaseOwner } from './test-database.js';

const producer = 'agent-fill';

async function installTestClock(tx: SqlExecutor): Promise<void> {
  await tx.query('CREATE SCHEMA test_clock');
  await tx.query(`CREATE FUNCTION test_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql
    AS $$ SELECT coalesce(nullif(current_setting('test_clock.wall', true), '')::timestamptz, pg_catalog.clock_timestamp()) $$`);
  await tx.query(`CREATE FUNCTION test_clock.transaction_timestamp() RETURNS timestamptz LANGUAGE sql
    AS $$ SELECT coalesce(nullif(current_setting('test_clock.begin', true), '')::timestamptz, pg_catalog.transaction_timestamp()) $$`);
}

async function setTestClock(tx: SqlExecutor, wall: string, begin?: string): Promise<void> {
  await tx.query("SELECT set_config('test_clock.wall', $1, true), set_config('test_clock.begin', $2, true)", [wall, begin ?? '']);
  await tx.query('SET LOCAL search_path TO test_clock, pg_catalog, public');
}

const earlier = '2000-01-01T00:00:00.000Z';

function countProductLookups(tx: SqlExecutor): () => number {
  let lookups = 0;
  const query = tx.query.bind(tx);
  tx.query = async <Row extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
    if (sql.includes("k.name='system.product' AND n.context_id=1")) lookups++;
    return await query<Row>(sql, values);
  };
  return () => lookups;
}

test.each(['system-installation', 'disk'])('%s survives a backward clock correction after BEGIN and across connections', async name => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const firstInstalled = Promise.withResolvers<void>();
  const secondConnected = Promise.withResolvers<void>();
  try {
    await owner.transaction('write', installTestClock);
    const dated = { kind: 'system.unit', uid: newUid(), key: {}, validFrom: '2001-01-01T00:00:00.000Z', producer: name, producerVersion: '1' };
    const first = owner.transaction('write', async tx => {
      const lookups = countProductLookups(tx);
      const pid = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const initial = await startupBinding(tx, EMPTY_CONTRACT, name);
      await setTestClock(tx, earlier);
      const cached = await startupBinding(tx, EMPTY_CONTRACT, name, undefined, undefined, { vertices: [dated], removals: [] });
      const cachedLookups = lookups();
      const uncached = await startupBinding(tx, EMPTY_CONTRACT, name, []);
      firstInstalled.resolve();
      await secondConnected.promise;
      return { pid, initial, cached, uncached, lookups: [cachedLookups, lookups()] };
    }).catch(error => { firstInstalled.reject(error); throw error; });
    const second = firstInstalled.promise.then(() => owner.transaction('write', async tx => {
      const lookups = countProductLookups(tx);
      const pid = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      secondConnected.resolve();
      await first;
      const begin = '2000-01-01T00:01:00.000Z';
      await setTestClock(tx, earlier, begin);
      const cached = await startupBinding(tx, EMPTY_CONTRACT, name);
      const cachedLookups = lookups();
      const uncached = await startupBinding(tx, EMPTY_CONTRACT, name, [{ kind: 'plugin', properties: [], assert: false, retractOwn: false }]);
      return { pid, cached, uncached, lookups: [cachedLookups, lookups()] };
    })).catch(error => { secondConnected.reject(error); throw error; });
    const [before, after] = await Promise.all([first, second]);
    expect(after.pid).not.toBe(before.pid);
    const { sourceUid, productUid } = before.initial.binding;
    const attempts = [before.initial, before.cached, before.uncached, after.cached, after.uncached];
    expect(attempts.map(attempt => attempt.binding.sourceUid)).toEqual(attempts.map(() => sourceUid));
    expect(before.lookups).toEqual([1, 2]);
    expect(after.lookups).toEqual([0, 1]);
    const operationUids = attempts.map(attempt => attempt.binding.operationUid);
    expect(new Set(operationUids).size).toBe(attempts.length);
    await owner.transaction('snapshot', async tx => {
      const plugins = await readKindAssertions(tx, 'vertex', 'plugin', ['installation', 'scope']);
      expect(plugins.filter(plugin => plugin.values.installation === JSON.stringify(['system-engine', name])
        && plugin.values.scope === productUid).map(plugin => plugin.uid)).toEqual([sourceUid]);
      const plugin = plugins.find(record => record.uid === sourceUid)!;
      const authorBirths = plugin.assertions.filter(assertion => assertion.property === '$exists');
      expect(authorBirths).toHaveLength(1);
      const birth = authorBirths[0]!;
      const operations = await readKindAssertions(tx, 'vertex', 'system.operation', [], { subjectUids: operationUids });
      const authors = await readKindAssertions(tx, 'edge', 'system.operation-author', []);
      expect(operations.map(operation => operation.uid).sort(byCodePoint)).toEqual(operationUids.sort(byCodePoint));
      for (const operation of operations) {
        const links = authors.filter(link => link.from === operation.id);
        expect(links.map(link => link.to)).toEqual([plugin.id]);
        const exists = operation.selectedAssertions.find(assertion => assertion.property === '$exists')!;
        expect(links[0]!.selectedAssertions.find(assertion => assertion.property === '$exists')?.validFrom).toBe(exists.validFrom);
        expect(exists.validFrom).toBe(birth.validFrom);
      }
      const future = '2100-01-01T00:00:00.000Z';
      for (const time of [{ validAt: earlier, recordedAt: future }, { validAt: future, recordedAt: earlier }]) {
        expect(await readKindAssertions(tx, 'vertex', 'plugin', [], { ...time, subjectUids: [sourceUid] })).toEqual([]);
      }
      for (const [validAt, expected] of [[earlier, []], [dated.validFrom, [dated.uid]]] as const) {
        const facts = await readKindAssertions(tx, 'vertex', dated.kind, [], { validAt, recordedAt: future, subjectUids: [dated.uid] });
        expect(facts.map(fact => fact.uid)).toEqual([...expected]);
      }
    });
  } finally { await owner.close(); }
});

test('registration reuses the retained installation key without backdating its existence', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  try {
    await owner.transaction('write', installTestClock);
    const input = { type: 'system', installationKey: 'fixture', scope: 'fixture-scope', version: '1' } as const;
    const original = await registerSystemSource(owner, EMPTY_CONTRACT, input);
    const rolledBackClock = {
      ...owner,
      transaction: ((kind, work, options) => owner.transaction(kind, async tx => {
        await setTestClock(tx, earlier, earlier);
        return await work(tx);
      }, options)) as typeof owner.transaction,
    };
    const repeated = await registerSystemSource(rolledBackClock, EMPTY_CONTRACT, { ...input, version: '2' });
    expect(repeated.uid).toBe(original.uid);
    await owner.transaction('snapshot', async tx => {
      const sources = await readKindAssertions(tx, 'vertex', 'source', ['scope', 'version']);
      const matching = sources.filter(source => source.values.scope === input.scope);
      expect(matching.map(source => source.uid)).toEqual([original.uid]);
      expect(matching[0]?.values.version).toBe('2');
      expect(matching[0]?.assertions.filter(assertion => assertion.property === '$exists')).toHaveLength(1);
    });
  } finally { await owner.close(); }
});

async function moveClockBack(tx: SqlExecutor): Promise<void> {
  // Simulate a clock correction after BEGIN without moving the shared server clock.
  await tx.query('CREATE SCHEMA test_clock');
  await tx.query(`CREATE FUNCTION test_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql
    AS $$ SELECT pg_catalog.transaction_timestamp() - interval '1 minute' $$`);
  await tx.query('SET LOCAL search_path TO test_clock, pg_catalog, public');
}

test('overlapping agent-fill startups in one transaction reuse its installation', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  try {
    await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'fixture'));
    const [first, second] = await owner.transaction('write', tx => Promise.all([
      startupBinding(tx, EMPTY_CONTRACT, producer),
      startupBinding(tx, EMPTY_CONTRACT, producer),
    ]));
    await owner.transaction('snapshot', async tx => {
      const operationUids = [first.binding.operationUid, second.binding.operationUid];
      const operations = await readKindAssertions(tx, 'vertex', 'system.operation', [], { subjectUids: operationUids });
      const plugins = await readKindAssertions(tx, 'vertex', 'plugin', ['label']);
      const authors = await readKindAssertions(tx, 'edge', 'system.operation-author', []);
      const installed = plugins.filter(plugin => plugin.values.label === producer);
      expect(installed.map(plugin => plugin.uid)).toEqual([first.binding.sourceUid]);
      expect(operations.map(operation => operation.uid).sort()).toEqual(operationUids.sort());
      for (const operation of operations) {
        expect(authors.filter(author => author.from === operation.id).map(author => author.to)).toEqual([installed[0]!.id]);
        expect(operation.selectedAssertions.find(assertion => assertion.property === '$exists')).toMatchObject({
          author: first.binding.sourceUid, operationUid: operation.uid,
        });
      }
    });
    // A different grant exercises discovery after commit even when the original grant is cached.
    const { binding: recovered } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, producer, []));
    expect(second.binding.sourceUid).toBe(first.binding.sourceUid);
    expect(second.binding.operationUid).not.toBe(first.binding.operationUid);
    expect(recovered.sourceUid).toBe(first.binding.sourceUid);
  } finally { await owner.close(); }
});

test.each(['plugin', 'system.unit'] as const)('a new %s remains active for operation publication if the database clock moves back', async endpoint => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  try {
    const unitUid = newUid();
    const { binding } = await owner.transaction('write', async tx => {
      if (endpoint === 'plugin') await moveClockBack(tx);
      const installed = await startupBinding(tx, EMPTY_CONTRACT, producer);
      const { operationUid, sourceUid, contractVersion } = installed.binding;
      const writer = { producer: sourceUid, producerVersion: contractVersion };
      await publishGraphDrafts(tx, installed.contract, {
        vertices: [{ kind: 'system.unit', uid: unitUid, key: {}, ...writer }], removals: [],
      });
      if (endpoint === 'system.unit') await moveClockBack(tx);
      await publishGraphDrafts(tx, installed.contract, {
        vertices: [{ kind: 'system.operation', uid: operationUid, key: {}, ...writer }], removals: [], edges: [{
          kind: 'system.operation-unit', from: { kind: 'system.operation', uid: operationUid, key: {} },
          to: { kind: 'system.unit', uid: unitUid, key: {} }, ...writer,
        }],
      });
      return installed;
    });
    await owner.transaction('snapshot', async tx => {
      const [operation] = await readKindAssertions(tx, 'vertex', 'system.operation', [], { subjectUids: [binding.operationUid] });
      const [plugin] = await readKindAssertions(tx, 'vertex', 'plugin', ['label'], { subjectUids: [binding.sourceUid] });
      const [unit] = await readKindAssertions(tx, 'vertex', 'system.unit', [], { subjectUids: [unitUid] });
      expect(operation?.uid).toBe(binding.operationUid);
      expect(plugin?.values.label).toBe(producer);
      expect(unit?.uid).toBe(unitUid);
      const authors = await readKindAssertions(tx, 'edge', 'system.operation-author', []);
      const units = await readKindAssertions(tx, 'edge', 'system.operation-unit', []);
      expect(authors.filter(edge => edge.from === operation!.id).map(edge => edge.to)).toEqual([plugin!.id]);
      expect(units.filter(edge => edge.from === operation!.id).map(edge => edge.to)).toEqual([unit!.id]);
    });
  } finally { await owner.close(); }
});

test.each(['direct', 'batched'] as const)('the %s lookup resolves a unit written before the database clock moves back', async lookup => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  try {
    await owner.transaction('write', async tx => {
      const { contract, binding } = await startupBinding(tx, EMPTY_CONTRACT, producer);
      const unit = { kind: 'system.unit', uid: newUid(), key: {} };
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...unit, producer: binding.sourceUid, producerVersion: binding.contractVersion }],
        removals: [],
      });

      await moveClockBack(tx);
      const resolved = lookup === 'direct'
        ? await resolveEntityRef(tx, contract, unit)
        : (await resolveEntityRefs(tx, contract, [unit]))[0];
      expect(resolved).toEqual({ id: expect.any(String), uid: unit.uid });
    });
  } finally { await owner.close(); }
});

test('an invalid startup contract leaves the next call on the transaction free to bind', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const invalid: GraphContract = {
    ...EMPTY_CONTRACT,
    vertex: [{
      name: 'fixture.invalid',
      table: generatedTableName('fixture.invalid', 'vertex'),
      capability: 'fixture',
      key: [],
      fields: [{ name: 'payload', type: 'json' }],
    }],
  };
  try {
    const [rejected, accepted] = await owner.transaction('write', tx => Promise.allSettled([
      startupBinding(tx, invalid, producer),
      startupBinding(tx, EMPTY_CONTRACT, producer),
    ]));
    expect(rejected.status === 'rejected' && rejected.reason.message).toContain('SCHEMA_INVALID fixture.invalid.payload');
    if (accepted.status === 'rejected') throw accepted.reason;
    const { binding } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, producer, []));
    expect(binding.sourceUid).toBe(accepted.value.binding.sourceUid);
  } finally { await owner.close(); }
});

test.each(['commit', 'rollback'] as const)('a concurrent engine start waits for the first installation to %s', async outcome => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const installed = Promise.withResolvers<{ pid: number; sourceUid: string }>();
  const contender = Promise.withResolvers<number>();
  const rollback = new Error('roll back the first installation');
  try {
    const first = owner.transaction('write', async tx => {
      const { rows: [session] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const { binding } = await startupBinding(tx, EMPTY_CONTRACT, 'disk');
      installed.resolve({ pid: session!.pid, sourceUid: binding.sourceUid });
      const pid = await contender.promise;
      const deadline = performance.now() + 10_000;
      do {
        const { rows: [lock] } = await tx.query<{ blocked: boolean }>(
          'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked', [pid]);
        if (lock!.blocked) {
          if (outcome === 'rollback') throw rollback;
          return binding;
        }
        await Bun.sleep(10);
      } while (performance.now() < deadline);
      throw new Error(`${import.meta.path}:274: PostgreSQL backend ${pid} never waited for startup backend ${session!.pid}`);
    }).catch(error => {
      installed.reject(error);
      throw error;
    });
    const second = installed.promise.then(previous => owner.transaction('write', async tx => {
      const { rows: [session] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      contender.resolve(session!.pid);
      const { binding } = await startupBinding(tx, EMPTY_CONTRACT, 'disk');
      return { previous, pid: session!.pid, binding };
    })).catch(error => { contender.reject(error); throw error; });
    const [initial, next] = await Promise.allSettled([first, second]);
    if (next.status === 'rejected') throw next.reason;
    const recovered = next.value;
    expect(recovered.pid).not.toBe(recovered.previous.pid);
    if (outcome === 'rollback') {
      expect(initial).toEqual({ status: 'rejected', reason: rollback });
      expect(recovered.binding.sourceUid).not.toBe(recovered.previous.sourceUid);
    } else {
      if (initial.status === 'rejected') throw initial.reason;
      expect(recovered.binding.sourceUid).toBe(initial.value.sourceUid);
      expect(recovered.binding.operationUid).not.toBe(initial.value.operationUid);
    }
    await owner.transaction('snapshot', async tx => {
      const plugins = await readKindAssertions(tx, 'vertex', 'plugin', ['installation']);
      expect(plugins.filter(plugin => plugin.values.installation === JSON.stringify(['system-engine', 'disk'])).map(plugin => plugin.uid))
        .toEqual([recovered.binding.sourceUid]);
    });
  } finally { await owner.close(); }
});
