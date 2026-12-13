import { describe, expect, test } from 'bun:test';
import { producerClean, producerSucceeded } from '../src/fill/producer-outcomes.js';
import { readProducerOutcomes, readProducerOutcomesIn } from '../src/graph/producer-outcomes.js';
import { pluginPartitionOutcome } from '../src/graph/plugin-turns.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { ensureVertex, publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { newUid } from '../src/graph/uid.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

describe('observable producer completion', () => {
  test('empty checks succeed and abstention is not successful completion', () => {
    for (const outcome of ['completed', 'unchanged', 'empty'] as const) expect(producerSucceeded(outcome)).toBe(true);
    for (const outcome of ['abstained', 'failed'] as const) expect(producerSucceeded(outcome)).toBe(false);
  });

  test('only a complete, problem-free success is a completion a finalizer may act on', () => {
    // A turn that published entries and could not read every place it selected is stored as `completed`: its
    // terminal state and its problems, not its outcome, say that its answer is not clean.
    expect(producerClean({ outcome: 'completed', end: 'partial', problems: 2 })).toBe(false);
    expect(producerClean({ outcome: 'completed', end: 'complete', problems: 1 })).toBe(false);
    expect(producerClean({ outcome: 'abstained', end: 'partial', problems: 0 })).toBe(false);
    expect(producerClean({ outcome: 'failed' })).toBe(false);
    expect(producerClean({ outcome: 'completed', end: 'complete', problems: 0 })).toBe(true);
    expect(producerClean({ outcome: 'inapplicable', end: 'inapplicable', problems: 0 })).toBe(true);
    // A deterministic stage of the run states no terminal decoration, so its success stands as a clean one.
    expect(producerClean({ outcome: 'completed' })).toBe(true);
  });

  test('a partitioned join carries its parts\' terminal state and problems into the joined completion', async () => {
    // A partitioned producer splits into one child per key and joins them (ALX-2106). The children publish what they
    // read, and a child whose turn ended partially is still published — so the join itself must carry the partial answer
    // and the places left unread, or the joined parent would look like a clean completion to a finalizer.
    const owner = await createTestDatabaseOwner();
    try {
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, EMPTY_CONTRACT);
        const run = await ensureVertex(tx, EMPTY_CONTRACT, { kind: 'system.run', key: {}, uid: newUid() });
        for (const [property, value] of Object.entries({ $exists: true, run_name: 'join-run' })) {
          await writeAssertion(tx, EMPTY_CONTRACT, { sort: 'vertex', kind: 'system.run', subjectId: run.nodeId, property, operation: 'assert', value });
        }
        for (const [unitId, generation, completion] of [
          ['parts/a', 1, { outcome: 'completed', end_state: 'partial', problems: 2 }],
          ['parts/b', 1, { outcome: 'completed', end_state: 'complete', problems: 3 }],
          ['parts/c', 1, { outcome: 'completed', end_state: 'complete', problems: 0 }],
        ] as const) {
          const subject = await ensureVertex(tx, EMPTY_CONTRACT, { kind: 'system.unit', key: {}, uid: newUid() });
          for (const [property, value] of Object.entries({ $exists: true, unit_name: unitId, generation, state: 'published', producer: 'parts', produced_kind: 'Item', produced: 1, ...completion })) {
            await writeAssertion(tx, EMPTY_CONTRACT, { sort: 'vertex', kind: 'system.unit', subjectId: subject.nodeId, property, operation: 'assert', value });
          }
          await publishGraphDrafts(tx, EMPTY_CONTRACT, { vertices: [], removals: [], edges: [{
            kind: 'system.unit-run', from: { kind: 'system.unit', key: {}, uid: subject.uid },
            to: { kind: 'system.run', key: {}, uid: run.uid }, producer: 'fixture', producerVersion: '1',
          }] });
        }
      });
      const partial = await pluginPartitionOutcome(owner, [{ runId: 'join-run', unitId: 'parts/a', generation: 1 }, { runId: 'join-run', unitId: 'parts/b', generation: 1 }]);
      expect(partial).toEqual({ complete: true, produced: 0, unchanged: false, end: 'partial', problems: 5 });
      // The joined parent published its facts, so its dependants run; a finalizer and a deferred replay refuse it.
      expect(producerSucceeded('completed')).toBe(true);
      expect(producerClean({ outcome: 'completed', end: partial.end, problems: partial.problems })).toBe(false);
      // A join whose parts all answered completely and read every place is the clean completion it reports.
      const clean = await pluginPartitionOutcome(owner, [{ runId: 'join-run', unitId: 'parts/c', generation: 1 }]);
      expect(clean).toEqual({ complete: true, produced: 0, unchanged: false, end: 'complete', problems: 0 });
      expect(producerClean({ outcome: 'completed', end: clean.end, problems: clean.problems })).toBe(true);
    } finally {
      await owner.close();
    }
  });

  test('reads graph-only outcomes with scalar identity and run-edge filters, optional metadata and code-point ordering', async () => {
    const owner = await createTestDatabaseOwner();
    try {
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, EMPTY_CONTRACT);
        let originalUnitUid = '';
        const runs = new Map<string, { nodeId: string; uid: string }>();
        for (const [runId, unitId, generation, metadata] of [
          ['first', 'z-unit', 1, { producer: 'check', outcome: 'completed', produced: 2, reason: 'partial answer', producer_version: 'v1' }],
          ['first', 'a-unit', 2, { producer: 'check', outcome: 'empty', produced: 0 }],
          ['first', 'a-unit', 1, { producer: 'check', outcome: 'failed', produced: 0, reason: 'adapter crashed' }],
          ['second', 'a-unit', 2, { producer: 'check', outcome: 'unchanged', produced: 1 }],
          ['first', 'pending', 1, {}],
        ] as const) {
          let run = runs.get(runId);
          if (run === undefined) {
            run = await ensureVertex(tx, EMPTY_CONTRACT, { kind: 'system.run', key: {}, uid: newUid() });
            for (const [property, value] of Object.entries({ $exists: true, run_name: runId })) {
              await writeAssertion(tx, EMPTY_CONTRACT, { sort: 'vertex', kind: 'system.run', subjectId: run.nodeId, property, operation: 'assert', value });
            }
            runs.set(runId, run);
          }
          const subject = await ensureVertex(tx, EMPTY_CONTRACT, { kind: 'system.unit', key: {}, uid: newUid() });
          if (unitId === 'z-unit') originalUnitUid = subject.uid;
          for (const [property, value] of Object.entries({ $exists: true, unit_name: unitId, generation, produced_kind: 'Problem', ...metadata })) {
            await writeAssertion(tx, EMPTY_CONTRACT, { sort: 'vertex', kind: 'system.unit', subjectId: subject.nodeId, property, operation: 'assert', value });
          }
          await publishGraphDrafts(tx, EMPTY_CONTRACT, { vertices: [], removals: [], edges: [{
            kind: 'system.unit-run', from: { kind: 'system.unit', key: {}, uid: subject.uid },
            to: { kind: 'system.run', key: {}, uid: run.uid }, producer: 'fixture', producerVersion: '1',
          }] });
        }
        await publishGraphDrafts(tx, EMPTY_CONTRACT, { vertices: [], removals: [], edges: [{
          kind: 'system.run-inherited-unit', from: { kind: 'system.run', key: {}, uid: runs.get('second')!.uid },
          to: { kind: 'system.unit', key: {}, uid: originalUnitUid }, producer: 'fixture', producerVersion: '1',
        }] });
      });
      const first = await readProducerOutcomes(owner, { runId: 'first' });
      expect(first).toEqual([
        { runId: 'first', unitId: 'a-unit', generation: 1, plugin: 'check', kind: 'Problem', outcome: 'failed', produced: 0, reason: 'adapter crashed' },
        { runId: 'first', unitId: 'a-unit', generation: 2, plugin: 'check', kind: 'Problem', outcome: 'empty', produced: 0 },
        { runId: 'first', unitId: 'z-unit', generation: 1, plugin: 'check', kind: 'Problem', outcome: 'completed', produced: 2, reason: 'partial answer', producerVersion: 'v1' },
      ]);
      // The alias a run that inherited a generation holds names the run that produced it, and keeps that run's own
      // answer beside the fill's bookkeeping «unchanged» (ALX-3959).
      expect(await readProducerOutcomes(owner, { unitId: 'a-unit', generation: 2 })).toEqual([
        first[1]!, { runId: 'second', unitId: 'a-unit', generation: 2, plugin: 'check', kind: 'Problem', outcome: 'unchanged', produced: 1 },
      ]);
      expect(await readProducerOutcomes(owner, { runId: 'second', unitId: 'z-unit' })).toEqual([{ ...first[2]!, runId: 'second', outcome: 'unchanged', producedIn: 'first', sourceOutcome: 'completed' }]);
      expect(await readProducerOutcomes(owner, { runId: 'first' })).toEqual(first);
      expect(await readProducerOutcomes(owner, { runId: 'missing' })).toEqual([]);
      await owner.transaction('snapshot', async tx => {
        const queries: { sql: string; values: readonly unknown[] }[] = [];
        const executor = { query: async <R extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
          queries.push({ sql, values: values ?? [] });
          return await tx.query<R>(sql, values);
        } };
        expect(await readProducerOutcomesIn(executor, {})).toHaveLength(5);
        expect(queries.some(({sql}) => /fill_unit|fill_event|fill_publication/.test(sql))).toBe(false);
        queries.length = 0;
        expect(await readProducerOutcomesIn(executor, { runId: 'second' })).toEqual([
          { runId: 'second', unitId: 'a-unit', generation: 2, plugin: 'check', kind: 'Problem', outcome: 'unchanged', produced: 1 },
          { ...first[2]!, runId: 'second', outcome: 'unchanged', producedIn: 'first', sourceOutcome: 'completed' },
        ]);
        const outcomeReads = queries.filter(({values}) =>
          values.some(value => Array.isArray(value) && value.includes('outcome')));
        expect(outcomeReads).toHaveLength(1);
        expect(outcomeReads[0]!.values[0]).toHaveLength(2);
      });
    } finally {
      await owner.close();
    }
  });
});
