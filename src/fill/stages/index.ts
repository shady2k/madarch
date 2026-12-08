/**
 * The single registration point for ordinary declared plugin execution (madarch-56a80): the executable registry a run
 * takes its stages from.
 *
 * What the registry declares without being driven — the stage ids and capabilities a product's workflow may name — is
 * `createEngineStageRegistry` in `./engine.ts`, so a reader of a manifest holds the declaration and never this module:
 * this one imports the plugin turn's body, and with it the fill's planner, the agent's server and the graph's writer.
 */
import { StageRegistry } from '../registry.js';
import { createPluginTurnStage, type PluginTurnWiring } from '../plugin-turns.js';

/** What the composition root hands the executable registry: the plugin turn's wiring, where the product runs one. */
export interface FillStageWiring {
  readonly plugins?: PluginTurnWiring;
}

/** A run executes only the plugins its product declares. */
export function createStageRegistry(wiring: FillStageWiring): StageRegistry {
  const registry = new StageRegistry();
  if (wiring.plugins !== undefined) registry.register(createPluginTurnStage(wiring.plugins));
  return registry;
}
