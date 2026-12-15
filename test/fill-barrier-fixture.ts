/**
 * The stage barrier's own fixture: a stage of the seam alone — roots it plans, and the finalizing barrier that
 * waits for them — over the real orchestrator, store and queue. PR A wires the seam and does not activate the
 * barrier in a production plan, so its cases stand a stage of their own.
 */
import { Type } from 'typebox';
import { createTestDatabaseOwner } from './test-database.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema } from '../src/graph/fill-orchestration.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage, type StageUnitScope } from '../src/fill/stage.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, createOrchestrator, stopHeartbeat, type FillOrchestrator, type OrchestratorLimits } from '../src/fill/orchestrator.js';
import { FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScheduling, finalizeRetirementsScope } from '../src/fill/plugin-turns.js';

/** The finalizing barrier's unit as the store names it inside the seam stage. */
export const BARRIER = `seams/${FINALIZE_RETIREMENTS_UNIT}`;

/** A stage of the seam alone: roots it plans, and the finalizing barrier that waits for them. */
export function seamsStage(options: { readonly roots: readonly string[]; readonly fail?: readonly string[]; readonly partial?: readonly string[]; readonly barrierFails?: { value: boolean }; readonly barrier?: boolean }): FillStage {
  // A stage that uses no deferred finalization plans its roots alone: nothing of its publications ever awaits a barrier.
  const units = (): StageUnitScope[] => [
    ...options.roots.map((root) => ({ id: root, scope: root })),
    ...(options.barrier === false ? [] : [{ id: FINALIZE_RETIREMENTS_UNIT, scope: finalizeRetirementsScope(options.roots) }]),
  ];
  return {
    id: 'seams', version: 1, consumes: { required: [], optional: [] }, produces: [],
    configSchema: Type.Object({}), defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 8 },
    plan: () => ({ units: units(), coverage: 'planned' }),
    unitScheduling(id, scope) {
      if (id === FINALIZE_RETIREMENTS_UNIT) return finalizeRetirementsScheduling(scope);
      return { after: [], group: id, concurrency: 1 };
    },
    execute: (unit, context) => {
      if (options.fail?.includes(unit.id) === true) throw new Error(`the ${unit.id} root failed`);
      // The barrier's own generation, failed on demand: a case proves that a clean generation the sweep replaced never
      // settles the root a newer generation failed over (ALX-2113).
      if (unit.id === FINALIZE_RETIREMENTS_UNIT && options.barrierFails?.value === true) throw new Error(`the ${unit.id} barrier failed`);
      if (options.partial?.includes(unit.id) === true) {
        // A turn that published entries and could not read every place it selected: `completed`, and not a clean answer.
        context.completeOutcome?.({ plugin: 'seam', kind: 'seam-output', outcome: 'completed', produced: 1, end: 'partial', problems: 2 });
        return { outcome: 'draft' };
      }
      context.completeOutcome?.({ plugin: 'seam', kind: 'seam-output', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
      return { outcome: 'draft' };
    },
  };
}

/** The orchestrator one case drives, and how it closes the store and its queue. */
export interface World {
  readonly orchestrator: FillOrchestrator;
  readonly close: () => Promise<void>;
}

/** The real store, queue and orchestrator, over one stage of the seam, with the named inputs the run reads. */
export async function barrierWorld(
  stage: FillStage,
  inputs: { value: string } | FillOrchestrator['inputs'] = { value: 'same' },
  limits: Partial<OrchestratorLimits> = {},
): Promise<World> {
  const owner = await createTestDatabaseOwner();
  await createOrchestratorSchema(owner);
  const queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  const orchestrator = createOrchestrator({
    database: owner, registry: new StageRegistry().register(stage), queue, queueName: 'fill-units', product: 'barrier-product',
    configuration: () => undefined,
    snapshot: () => ({ repository: 'example.invalid/product', defaultBranch: 'main', commit: 'abc', registryHash: 'registry' }),
    graph: () => ({ query: async () => [] }),
    // The barrier's own key never moves with the roots': only a root's named inputs decide what it finalizes.
    inputs: typeof inputs === 'function' ? inputs : (ref) => ({ input: ref.stageUnitId === FINALIZE_RETIREMENTS_UNIT ? 'same' : inputs.value }),
    operations: fixtureOperations(owner),
    limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0, ...limits },
  });
  return { orchestrator, close: async () => { stopHeartbeat(orchestrator); await queue.stop(); await owner.close(); } };
}
