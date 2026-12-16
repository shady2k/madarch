/** Trusted immediate operations for scheduler fixtures, and the closed deferred replay a barrier asks for. */
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { UnitOperations } from '../src/fill/orchestrator.js';
import type { StageContext } from '../src/fill/stage.js';
import { EMPTY_CONTRACT, type GraphContract } from '../src/graph/contract.js';
import { readUnitGenerationIn, type FillStateSnapshotDatabase } from '../src/graph/fill-state.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { changeOperationRunState, createOperationHost, replayDeferredOperation, resolveOperationScope } from '../src/graph/operation-host.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts, type WriteCapability } from '../src/graph/write.js';

export async function readUnitGeneration(database: FillStateSnapshotDatabase, unitId: string, generation: number) {
  return database.transaction('snapshot', tx => readUnitGenerationIn(tx, unitId, generation));
}

/** The one contract the fixture's units are read and written under. */
const FIXTURE_CONTRACT = withAssertionContract(EMPTY_CONTRACT);

/** What one fixture producer may write: its name and the permissions its declaration grants. */
export interface FixtureProducer {
  readonly sourceName: string;
  readonly permissions: WriteCapability['permissions'];
}

/**
 * The deferred replay a fixture wires: the roots the barrier waits for and the producers the fixture declares,
 * each with its own permissions. A ref naming a producer this map does not hold is refused, so a case proves
 * that authority comes from the original producer's declaration and never from the unit asking for the replay.
 */
export interface FixtureDeferredReplay {
  readonly roots: readonly string[];
  readonly producers: Readonly<Record<string, FixtureProducer>>;
}

export function fixtureOperations(owner: DatabaseOwner, replay?: FixtureDeferredReplay, declared: GraphContract = FIXTURE_CONTRACT): UnitOperations {
  const scopes = new Map<string, { binding: Awaited<ReturnType<typeof startupBinding>>['binding']; contract: Awaited<ReturnType<typeof startupBinding>>['contract']; runUid: string }>();
  let installed: Awaited<ReturnType<typeof startupBinding>> | undefined;
  return {
    open: async ({ unit, plan, job, queue }) => {
      const opened = await owner.transaction('write', async (tx) => {
        installed ??= await startupBinding(tx, declared, 'scheduler-fixture');
        const { binding, contract } = installed;
        const scope = await resolveOperationScope(tx, contract, binding, { runId: unit.runId, unitId: unit.unitId, generation: unit.generation, scope: plan.stageUnitId });
        return { binding, contract, ...scope };
      });
      scopes.set(unit.runId, opened);
      return { sourceUid: opened.binding.sourceUid, unitUid: opened.unitUid, host: createOperationHost({
        owner, queue, job, contract: opened.contract, capability: opened.binding,
        runUid: opened.runUid, unitUid: opened.unitUid,
        fillScope: { runId: unit.runId, unitId: unit.unitId, generation: unit.generation },
      }) };
    },
    setRunState: async (runId, state, tx) => {
      const scope = scopes.get(runId);
      if (scope !== undefined) {
        if (tx) await changeOperationRunState(tx, scope.contract, scope.binding, scope.runUid, state);
        else await owner.transaction('write', async (tx) => await changeOperationRunState(tx, scope.contract, scope.binding, scope.runUid, state));
      }
    },
    ...(replay === undefined ? {} : {
      /**
       * The narrow replay seam over the same real host: the fixture derives the ORIGINAL producer's capability from
       * its own declaration and hands it to the writer, while the barrier's identity stays the one its unit record
       * names. It is never a stub with unconditional rights — a producer the fixture does not declare, and a group
       * the declaration does not grant, are refused by the writer itself.
       */
      replayDeferredOperation: async ({ unit, job, queue }, ref) => {
        const producer = replay.producers[ref.unitId];
        if (producer === undefined) throw new Error(`the fixture declares no producer for ${ref.unitId}`);
        // The producer's grant is resolved inside the replay's own transaction, and only once the attempt proved
        // current: the fixture writes nothing on a refused, blocked or cached call, because the whole transaction rolls
        // back. The binding names the replay's own operation explicitly, so resolving it states no operation and no
        // author edge of its own — the same read-only resolution the product's wiring uses (ALX-2107).
        return await replayDeferredOperation({ owner, queue, job, contract: declared,
          barrier: { runId: unit.runId, unitId: unit.unitId, generation: unit.generation },
          capability: async (tx) => (await startupBinding(tx, declared, producer.sourceName, producer.permissions, newUid())).binding,
          roots: replay.roots }, ref);
      },
    }),
  };
}

/** State a real graph fact on the fixture unit through its fenced operation host. */
export async function writeFixtureFact(context: StageContext, evidence: string, value: unknown, key = 'fixture-fact'): Promise<void> {
  if (!context.executeOperation || !context.operationUnitUid || !context.operationSourceUid) throw new Error('fixture stage requires trusted immediate operations');
  const uid = context.operationUnitUid;
  const producer = context.operationSourceUid;
  await context.executeOperation(key, { evidence, value }, async (tx) => {
    await publishGraphDrafts(tx, withAssertionContract(EMPTY_CONTRACT), { vertices: [{ kind: 'system.unit', uid, key: {}, values: { scope: JSON.stringify({ evidence, value }) }, producer, producerVersion: 'fixture-v1' }], edges: [], removals: [] });
    return { accepted: true };
  });
}
