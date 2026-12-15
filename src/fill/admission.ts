import type { FillStepDefinition } from '../model/fill-step-view.js';
import type { planManifestFill } from '../plugin/fill-declarations.js';

type DeclarationPlan = ReturnType<typeof planManifestFill>;
type Turn = { readonly plugin: string; readonly kind: string };

export interface FillExecutorChoice {
  readonly agent: string | null;
  readonly model: string | null;
  readonly reasoning: string | null;
}

export interface FillAdmissionSettings {
  readonly language: string;
  readonly tokenCap?: number;
  readonly maxUnits?: number;
  readonly retries?: number;
}

export interface FillAdmission {
  readonly planDigest: string;
  readonly manifestPoint?: import('../graph/manifest-publication.js').PublishedManifestPoint;
  readonly commit?: string;
  readonly executor: FillExecutorChoice;
  readonly reasoningUnavailable?: boolean;
  readonly settings: FillAdmissionSettings;
  readonly targets: {
    readonly mode: 'all' | 'kinds' | 'vertex';
    readonly kinds: readonly string[];
    readonly requested: readonly string[];
    readonly vertex?: string;
    readonly pluginsOnly: boolean;
  };
  readonly declaration: ReturnType<typeof captureDeclarationPlan>;
  readonly steps?: readonly FillStepDefinition[];
}

/** The declaration planner's decisions the plugin stage consumes, in a form the run can retain. */
export function captureDeclarationPlan(plan: DeclarationPlan, refreshes: ReadonlyMap<string, readonly string[]>) {
  return {
    refreshes: [...refreshes],
    order: plan.order,
    agentNeeds: plan.agentNeeds,
    errors: plan.errors,
    skipped: plan.skipped,
    fields: plan.selectedKinds.map(kind => ({
      kind,
      lastProducers: [...plan.fieldProducers(kind).keys()].map(field => [field, plan.lastProducer(kind, field) ?? null] as const),
      keyParents: plan.keyParentRoles(kind),
    })),
    turns: plan.order.flatMap(plugin => [...(plan.outputs.get(plugin) ?? [])].map(([kind, fields]) => ({
      plugin, kind, fields,
      concurrency: plan.concurrency.get(plugin) ?? 1,
      reads: plan.readsFor(plugin, kind),
      predecessors: plan.unitPredecessors(plugin, kind),
      required: plan.hardPredecessors(plugin, kind),
      parents: plan.parentPredecessors(plugin, kind),
    }))),
  };
}

export type ExecutableDeclarations = Pick<DeclarationPlan,
  'order' | 'agentNeeds' | 'errors' | 'skipped' | 'outputs' | 'concurrency' | 'readsFor' | 'unitPredecessors'
  | 'hardPredecessors' | 'parentPredecessors' | 'keyParentRoles' | 'lastProducer'> & {
    readonly refreshes?: ReadonlyMap<string, readonly string[]>;
  };

export function admittedDeclarations(plan: FillAdmission['declaration']): ExecutableDeclarations {
  const key = (turn: Turn) => JSON.stringify([turn.plugin, turn.kind]);
  const turns = new Map(plan.turns.map(turn => [key(turn), turn]));
  const kinds = new Map(plan.fields.map(fields => [fields.kind, {
    lastProducers: new Map(fields.lastProducers), keyParents: fields.keyParents,
  }]));
  const outputs = new Map<string, Map<string, readonly string[]>>();
  for (const { plugin, kind, fields } of plan.turns) {
    let kinds = outputs.get(plugin);
    if (kinds === undefined) {
      kinds = new Map();
      outputs.set(plugin, kinds);
    }
    kinds.set(kind, fields);
  }
  const get = (plugin: string, kind: string) => turns.get(key({ plugin, kind }));
  return {
    ...(plan.refreshes === undefined ? {} : { refreshes: new Map(plan.refreshes) }),
    order: plan.order, agentNeeds: plan.agentNeeds, errors: plan.errors, skipped: plan.skipped, outputs,
    concurrency: new Map(plan.turns.map(turn => [turn.plugin, turn.concurrency])),
    readsFor: (plugin, kind) => get(plugin, kind)?.reads ?? [],
    unitPredecessors: (plugin, kind) => get(plugin, kind)?.predecessors ?? [],
    hardPredecessors: (plugin, kind) => get(plugin, kind)?.required ?? [],
    parentPredecessors: (plugin, kind) => get(plugin, kind)?.parents ?? [],
    keyParentRoles: kind => kinds.get(kind)?.keyParents ?? [],
    lastProducer: (kind, field) => kinds.get(kind)?.lastProducers.get(field) ?? undefined,
  };
}

export class FillPlanConflict extends Error {}

export class InvalidFillSelection extends Error {}

export class FillPlanChanged extends Error {
  constructor(detail: string) {
    super(`The confirmed fill plan can no longer run. Prepare a new plan. ${detail}`);
  }
}
