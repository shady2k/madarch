/** Shared public projection of the plan's roots, with durable run observations when available. */
import { FillPlanConflict } from '../fill/admission.js';
import { unitIdFor } from '../fill/orchestrator.js';
import type { FillStep, FillStepDefinition, FillStepObservation } from '../model/fill-step-view.js';
import { byCodePoint } from '../model/order.js';

export function fillStepKey(stage: string, id: string): string {
  return JSON.stringify([stage, id]);
}

function fillStepTopology(definitions: readonly FillStepDefinition[], location: string) {
  const steps = new Map<string, FillStepDefinition & { dependsOn: string[]; stepKey: string }>();
  for (const definition of definitions) {
    const { stage, id, after } = definition;
    const stepKey = fillStepKey(stage, id);
    if (steps.has(stepKey)) throw new FillPlanConflict(`${location}: Duplicate fill step ${stepKey}`);
    const dependsOn = [...new Set(after.map(dependency => fillStepKey(stage, dependency)))].sort(byCodePoint);
    steps.set(stepKey, { ...definition, stepKey, dependsOn });
  }
  const dependants = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const ready: string[] = [];
  const ordered = [...steps.values()].sort((left, right) => byCodePoint(left.stepKey, right.stepKey));
  for (const step of ordered) {
    remaining.set(step.stepKey, step.dependsOn.length);
    if (step.dependsOn.length === 0) ready.push(step.stepKey);
    for (const trigger of step.addedCheck?.by ?? []) {
      const key = fillStepKey(step.stage, trigger);
      if (!steps.has(key)) throw new FillPlanConflict(`${location}: Unknown trigger ${key} of added fill check ${step.stepKey}`);
    }
    for (const dependency of step.dependsOn) {
      if (!steps.has(dependency)) throw new FillPlanConflict(`${location}: Unknown fill step dependency ${dependency} of ${step.stepKey}`);
      const following = dependants.get(dependency) ?? [];
      following.push(step.stepKey);
      dependants.set(dependency, following);
    }
  }
  for (let index = 0; index < ready.length; index++) {
    for (const next of dependants.get(ready[index]!) ?? []) {
      const count = remaining.get(next)! - 1;
      remaining.set(next, count);
      if (count === 0) ready.push(next);
    }
  }
  if (ready.length !== ordered.length) {
    const blocked = ordered.filter(step => remaining.get(step.stepKey)! > 0);
    throw new FillPlanConflict(`${location}: Fill step dependency cycle blocks ${blocked.map(step => step.stepKey).join(', ')}`);
  }

  return { ordered, dependencyOrder: ready };
}

export function fillStepDependencyOrder(definitions: readonly FillStepDefinition[], location: string): readonly string[] {
  return fillStepTopology(definitions, location).dependencyOrder;
}

export function countFillSteps(steps: readonly FillStep[]) {
  return {
    total: steps.length,
    pending: steps.filter(step => step.state === 'pending').length,
    ready: steps.filter(step => step.state === 'ready').length,
    waiting: steps.filter(step => step.state === 'waiting').length,
    running: steps.filter(step => step.state === 'running').length,
    settled: steps.filter(step => step.state === 'settled').length,
  };
}

export function runnableSteps(steps: readonly FillStep[]): number {
  // retry_wait projects as running, so unlike runEvidence it is not runnable here.
  return steps.filter(step => step.state === 'ready' || step.state === 'pending').length;
}

export function validateFillStepPlan(definitions: readonly FillStepDefinition[], location: string): void {
  fillStepTopology(definitions, location);
}

export function projectFillSteps(
  definitions: readonly FillStepDefinition[],
  attemptLimit: number,
  observations: ReadonlyMap<string, FillStepObservation> = new Map(),
  runEnded = false,
  location = `${import.meta.path}:1`,
  initialDefinitions: readonly FillStepDefinition[] = definitions,
  addedDefinitions: readonly FillStepDefinition[] = [],
): FillStep[] {
  const initial = fillStepTopology(initialDefinitions, location).ordered.map(step => step.stepKey);
  const rank = new Map(initial.map((key, index) => [key, index]));
  for (const step of addedDefinitions) {
    const key = fillStepKey(step.stage, step.id);
    if (!rank.has(key)) rank.set(key, rank.size);
  }
  const { ordered: topology } = fillStepTopology(definitions, location);
  for (const step of topology) if (!rank.has(step.stepKey)) rank.set(step.stepKey, rank.size);
  const steps = topology.map(({ stage, id, plugin, kind, stepKey, dependsOn, addedCheck, forecast }): FillStep => {
    const order = rank.get(stepKey)!;
    const observation = observations.get(stepKey);
    return ({
    stepKey, stage, plugin, kind, dependsOn, attemptLimit, order, unitId: unitIdFor(stage, id),
    addedCheck: addedCheck === undefined ? null : {
      bySteps: [...new Set(addedCheck.by.map(id => fillStepKey(stage, id)))].sort(byCodePoint), reason: addedCheck.reason,
    },
    executorType: plugin === null ? 'engine' : null,
    state: 'pending', outcome: null, reuse: null, wait: null,
    changes: { availability: 'unavailable', counts: { created: 0, updated: 0, retired: 0 }, created: [], updated: [], retired: [] }, attempt: 0, attemptReason: null,
    ...observation,
    ...(forecast === undefined ? {} : { forecast }),
    ...(runEnded ? { state: 'settled', wait: observation?.state === 'settled' ? observation.wait : null } : {}),
    });
  });
  const state = new Map(steps.map(step => [step.stepKey, step.state]));
  return steps.map(step => {
    const waitsForDependency = step.state === 'pending' && step.dependsOn.some(key => state.get(key) !== 'settled');
    return waitsForDependency ? { ...step, state: 'waiting', wait: { reason: 'Waiting for prerequisite steps to settle.' } } : step;
  });
}
