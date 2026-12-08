/**
 * The single registration point for ordinary declared plugin execution (madarch-56a80): the executable registry a run
 * takes its stages from.
 *
 * What the registry declares without being driven — the stage ids, capabilities and configuration schema a product's
 * workflow may name — is the engine's one list of declared stages (`./declarations.ts`), which the declaration registry
 * (`./engine.ts`) is built from too. This module adds the body each declared stage runs, and it holds them in a table
 * keyed by the ids that list declares: a stage declared without a body, or a body for a stage nothing declares, is a
 * type error, so the two readers of the list can never disagree about which stages exist.
 *
 * A reader of a manifest holds the declaration and never this module: this one imports the plugin turn's body, and
 * with it the fill's planner, the agent's server and the graph's writer.
 */
import { StageRegistry } from '../registry.js';
import type { FillStage } from '../stage.js';
import { createPluginTurnStage, type PluginTurnWiring } from '../plugin-turns.js';
import { DECLARED_STAGES, type DeclaredStage, type DeclaredStageId } from './declarations.js';
import { PLUGIN_TURN_STAGE_ID } from './plugin-turn-declaration.js';

/** What the composition root hands the executable registry: the plugin turn's wiring, where the product runs one. */
export interface FillStageWiring {
  readonly plugins?: PluginTurnWiring;
}

/**
 * The executable body of each declared stage, keyed by every id the declarations hold. A body answers `undefined`
 * where the wiring gives the stage nothing to run with, so a run without an agent holds no agent stage.
 */
const STAGE_BODIES: { readonly [Id in DeclaredStageId]: (wiring: FillStageWiring) => FillStage | undefined } = {
  [PLUGIN_TURN_STAGE_ID]: (wiring) => (wiring.plugins === undefined ? undefined : createPluginTurnStage(wiring.plugins)),
};

/** A run executes only the plugins its product declares. */
export function createStageRegistry(wiring: FillStageWiring): StageRegistry {
  return registerDeclaredStages(wiring, DECLARED_STAGES, STAGE_BODIES);
}

/**
 * Builds the executable registry over one list of declarations and the body each of them runs. The table of bodies is
 * keyed by the list's own ids, so the two cannot part company: a declaration the table lacks is a type error, and so
 * is a body for an id nothing declares. A body that registers another stage's id is refused here rather than run.
 */
export function registerDeclaredStages<Id extends string>(
  wiring: FillStageWiring,
  stages: readonly DeclaredStage<Id>[],
  bodies: { readonly [Key in Id]: (wiring: FillStageWiring) => FillStage | undefined },
): StageRegistry {
  const registry = new StageRegistry();
  for (const stage of stages) {
    const built = bodies[stage.id](wiring);
    if (built === undefined) continue;
    if (built.id !== stage.id) {
      throw new Error(`the body registered for the declared stage "${stage.id}" builds the stage "${built.id}": a declared stage is the stage that runs (src/fill/stages/index.ts)`);
    }
    registry.register(built);
  }
  return registry;
}
