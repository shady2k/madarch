/**
 * The engine's declaration registry (madarch-56a80): the stages a product's workflow may name, stated as declarations
 * and never driven.
 *
 * A workflow is validated where a manifest is read — the product's own manifest layer and the publication — so this
 * registry is what those readers hold, and it must stay free of the fill's body. It therefore holds `StageDeclaration`s
 * built from the engine's one list of declared stages (`./declarations.ts`): a declaration carries no `plan` and no
 * `execute`, so a validation that wanted to drive a stage could not — the run is impossible by type, not refused at
 * run time.
 *
 * The executable registry, whose plugin turn runs, is built by the product's composition root over the same list
 * (`createStageRegistry` in `./index.ts`) and handed to the run.
 */
import { StageDeclarationRegistry } from '../registry.js';
import { DECLARED_STAGES, type DeclaredStage } from './declarations.js';

/** The declared stages of the engine's one list, as a registry that names stages and runs none. */
export function createEngineStageRegistry(stages: readonly DeclaredStage[] = DECLARED_STAGES): StageDeclarationRegistry {
  const registry = new StageDeclarationRegistry();
  for (const stage of stages) registry.register(stage.declare());
  return registry;
}
