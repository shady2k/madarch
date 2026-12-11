/**
 * The plugin turn's declaration (madarch-56a80): what the fill's one executable stage states about itself — its id, its
 * capabilities, the unit that finishes its deferred work, its configuration and its defaults — without the code that
 * plans or runs a unit.
 *
 * The declaration stands here, apart from the stage's body, because two readers need it and only one of them runs
 * anything: the product's own composition root builds the executable stage (`src/fill/stages/index.ts` → the plugin
 * turn), and the engine's declaration registry answers what a workflow may name (`src/fill/stages/engine.ts`). A
 * workflow is validated by the product's manifest layer and by the publication, so a declaration registry that pulled
 * the stage's body would pull the whole fill — the orchestrator, the agent's loopback listener and the graph's writer — into
 * every module that reads a manifest, and the import graph would close a cycle over the graph store (madarch-56a80).
 *
 * Nothing here imports another fill module except the stage contract itself: the declaration is data.
 */
import { Type } from 'typebox';
import { DEFAULT_STAGE_DEFAULTS, PRODUCT_FACT_SCOPE, type StageDeclaration, type StageDefaults } from '../stage.js';

/** The id the fill's one executable stage declares, and the id a product's workflow names it by. */
export const PLUGIN_TURN_STAGE_ID = 'plugin-turns';

/**
 * The unit id of the plugin turn's finalizing barrier (decision 0027): the one unit that finishes the deferred
 * retirements a run's plan recorded, and the only unit a final `facts.apply` is admitted under.
 */
export const FINALIZE_RETIREMENTS_UNIT = 'finalize-retirements';

/** What a stage states about itself: the stage contract's own declaration type, stated once in `../stage.js`. */
export type { StageDeclaration };

/** The defaults the plugin turn declares: the stage default with the plugins' own concurrency beside it. */
function pluginTurnDefaults(concurrency: number): StageDefaults {
  return { ...DEFAULT_STAGE_DEFAULTS, enabled: true, concurrency: concurrency || 1, config: {} };
}

/**
 * The plugin turn's declaration, as the registry holds it: one stage that consumes nothing the engine's other stages
 * produce and claims the product's plugin facts. `pluginConcurrency` is the sum of the declared plugins' own
 * concurrency, and only its default matters to a reader that never drives the stage.
 */
export function pluginTurnStageDeclaration(pluginConcurrency: number): StageDeclaration {
  return {
    id: PLUGIN_TURN_STAGE_ID,
    // 12: a plugin turn and the fill agent read the product's linked repositories alone (ALX-1937); the input
    // contract of every unit moved, so a run on an unchanged commit plans its units again instead of inheriting the
    // publication of a turn that read the product's own checkout.
    // 13: partitioned edge outputs can carry an earlier producer's edges without owning its file vertices.
    // 14: Git commit leaves preserve their planned history positions and read only addressed objects.
    // 15: applicability describes the whole kind and agent turns can wait for its deterministic producers.
    // 16: the root keeps enumeration coverage after a split, and path selections are separate reuse inputs.
    // 17: ordinary dependency reads see standing facts across incremental publications.
    // 18: applicability is qualified by the pinned producer and its declaration.
    // 19: a plugin turn's named inputs name the run's code repositories and the unit's own plugin lock, so a commit to
    // the product's own files, or another plugin's lock, no longer re-plans the deterministic partitions it did not move
    // (madarch-aljjs).
    version: 19,
    consumes: { required: [], optional: [] },
    produces: [{ kind: 'plugin-claim', schemaVersion: 1, scope: PRODUCT_FACT_SCOPE }],
    after: [],
    finalizesDeferred: FINALIZE_RETIREMENTS_UNIT,
    configSchema: Type.Object({}),
    defaults: pluginTurnDefaults(pluginConcurrency),
  };
}
