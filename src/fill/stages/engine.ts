/**
 * The engine's declaration registry (madarch-56a80): the stages a product's workflow may name, stated as declarations
 * and never driven.
 *
 * A workflow is validated where a manifest is read — the product's own manifest layer and the publication — so this
 * registry is what those readers hold, and it must stay free of the fill's body. It therefore registers the plugin
 * turn's declaration (`./plugin-turn-declaration.ts`) with a plan and an execute that refuse to run: a derived stage
 * graph reads `id`, `consumes`, `produces` and `after` only, and a validation that drove a stage would be a validation
 * planning a fill.
 *
 * The executable registry, whose plugin turn runs, is built by the product's composition root
 * (`createStageRegistry` in `./index.ts`) and handed to the run.
 */
import { StageRegistry } from '../registry.js';
import type { FillStage } from '../stage.js';
import { PLUGIN_TURN_STAGE_ID, pluginTurnStageDeclaration } from './plugin-turn-declaration.js';

/** A stage a run never reaches: the registry that holds it names stages, it does not plan or run them. */
function declarationOnlyStage(declaration: ReturnType<typeof pluginTurnStageDeclaration>): FillStage {
  return {
    ...declaration,
    unitScheduling: () => ({ after: [], group: PLUGIN_TURN_STAGE_ID, concurrency: declaration.defaults.concurrency }),
    plan: async () => ({ units: [], coverage: 'nothing-found' }),
    async execute() {
      throw new Error('the engine\'s stage registry declares the stages a workflow may name, and no run takes its stages from it (src/fill/stages/engine.ts)');
    },
  };
}

/** Pure declarations for workflow validation; this registry is never driven. */
export function createEngineStageRegistry(): StageRegistry {
  const registry = new StageRegistry();
  registry.register(declarationOnlyStage(pluginTurnStageDeclaration(1)));
  return registry;
}
