/**
 * The stages this engine declares, in one list (madarch-56a80): the single source a workflow's validation and a run's
 * registration are both built from.
 *
 * A stage is declared once, here, and two readers are built over this list: the engine's declaration registry, which
 * answers what a product's workflow may name (`./engine.ts`), and the executable registry a run takes its stages from
 * (`./index.ts`, through the composition root). A stage added to this list is therefore a stage a workflow may name
 * *and* a stage a run knows, or the build fails: the executable registry's bodies are keyed by exactly the ids this
 * list declares, so a declaration without a body and a body without a declaration are both type errors. The two
 * readers can no longer disagree, which is what the two separate lists let them do — a stage only the run knew was
 * refused as unknown, and a stage only the validation knew never ran.
 *
 * This module imports no fill body: it states declarations, and the plugin turn's executable stage imports the fill
 * (the orchestrator, the agent's server and the graph's writer). A declaration list that pulled the body would close
 * the import graph over the graph store again (madarch-56a80).
 */
import type { StageDeclaration } from '../stage.js';
import { PLUGIN_TURN_STAGE_ID, pluginTurnStageDeclaration } from './plugin-turn-declaration.js';

/** One stage the engine declares: the id a workflow names it by, and how a reader reads what it states about itself. */
export interface DeclaredStage<Id extends string = string> {
  /** The stage's id, as a product's workflow names it and as the executable registry registers it. */
  readonly id: Id;
  /**
   * What the stage states about itself, as a reader that validates manifests reads it. A reader never drives the
   * stage, so the plugin turn declares one unit's concurrency: only a run's wiring knows how many plugin units a
   * product's declared plugins may run at once.
   */
  declare(): StageDeclaration;
}

/** The stages the engine declares: the stages a product's workflow may name, and the stages a run can enable. */
export const DECLARED_STAGES = [
  {
    id: PLUGIN_TURN_STAGE_ID,
    declare: () => pluginTurnStageDeclaration(1),
  },
] as const satisfies readonly DeclaredStage[];

/** The id of a stage the engine declares: the key of every declaration and of every executable body. */
export type DeclaredStageId = (typeof DECLARED_STAGES)[number]['id'];
