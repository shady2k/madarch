/** Trusted immediate operations for scheduler fixtures; no private drafts or fact replay. */
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { UnitOperations } from '../src/fill/orchestrator.js';
import type { StageContext } from '../src/fill/stage.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { changeOperationRunState, createOperationHost, replayDeferredOperation, resolveOperationScope } from '../src/graph/operation-host.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { publishGraphDrafts, type WriteCapability } from '../src/graph/write.js';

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

export function fixtureOperations(owner: DatabaseOwner, replay?: FixtureDeferredReplay): UnitOperations {
  const scopes = new Map<string, { binding: Awaited<ReturnType<typeof startupBinding>>['binding']; contract: Awaited<ReturnType<typeof startupBinding>>['contract']; runUid: string }>();
  let installed: Awaited<ReturnType<typeof startupBinding>> | undefined;
  return {
    open: async ({ unit, plan, job, queue }) => {
      const opened = await owner.transaction('write', async (tx) => {
        installed ??= await startupBinding(tx, EMPTY_CONTRACT, 'scheduler-fixture');
        const { binding, contract } = installed;
        const scope = await resolveOperationScope(tx, contract, binding, { runId: unit.runId, unitId: unit.unitId, generation: unit.generation, scope: plan.stageUnitId });
        return { binding, contract, ...scope };
      });
      scopes.set(unit.runId, opened);
      return { sourceUid: opened.binding.sourceUid, unitUid: opened.unitUid, host: createOperationHost({ owner, queue, job, contract: opened.contract, capability: opened.binding, runUid: opened.runUid, unitUid: opened.unitUid }) };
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
        const opened = await owner.transaction('write', async (tx) => {
          const original = await startupBinding(tx, EMPTY_CONTRACT, producer.sourceName, producer.permissions);
          const barrier = await startupBinding(tx, original.contract, 'scheduler-fixture');
          const scope = await resolveOperationScope(tx, original.contract, barrier.binding, { runId: unit.runId, unitId: unit.unitId, generation: unit.generation });
          await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
          return { contract: original.contract, capability: original.binding, ...scope };
        });
        return await replayDeferredOperation({ owner, queue, job, contract: opened.contract, runUid: opened.runUid, unitUid: opened.unitUid, capability: opened.capability, roots: replay.roots }, ref);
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
