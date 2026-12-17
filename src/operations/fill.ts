import { FillPlanConflict, InvalidFillSelection } from '../fill/admission.js';
import { z } from 'zod';
import type { KnowledgeProduct } from '../knowledge/product.js';
import { RUN_PHASES } from '../fill/fsm.js';
import { join } from 'node:path';
import { KINDS_FILE } from '../product/manifest/kinds.js';
import { fillStepChangePage, fillStepView } from '../model/fill-step-view.js';
import { failure, operation, type CliValue, type OperationContext } from './contract.js';

export type FillOperations = Pick<KnowledgeProduct,
  'folder' | 'resolveFillTargets' | 'fillPlan' | 'startFill' | 'fillRuns' | 'fillRunStatus' | 'fillRunStepChanges' | 'controlFillRun' | 'resumeFillRun' | 'finishFillRunPartial'>;

const text = z.string().trim().min(1);
const words = z.array(z.string());
const choice = z.string().nullable().optional();
const selection = { selected: z.array(text).min(1).optional(), vertex: text.optional(), pluginsOnly: z.boolean().optional() };
const pressSettings = {
  agent: choice, model: choice, reasoning: choice, language: z.enum(['en', 'ru']).optional(),
  tokenCap: z.int().positive().nullable().optional(), maxUnits: z.int().positive().nullable().optional(),
  retries: z.int().nonnegative().nullable().optional(),
};
const stepCounters = z.strictObject({ total: z.int().nonnegative(), pending: z.int().nonnegative(), ready: z.int().nonnegative(), waiting: z.int().nonnegative(), running: z.int().nonnegative(), settled: z.int().nonnegative() });
const planView = z.strictObject({
  steps: z.array(fillStepView), runnableCount: z.int().nonnegative(), planningClosed: z.boolean(),
  stepCounters,
  selectedKinds: words, requestedKinds: words, order: words, pluginsOnly: z.boolean(),
  plugins: z.array(z.strictObject({ name: z.string(), labels: z.record(z.string(), z.string()), agent: z.boolean() })),
  added: z.array(z.strictObject({ kind: z.string(), neededBy: z.string() })),
  units: z.array(z.strictObject({ plugin: z.string(), kind: z.string() })),
  kinds: z.array(z.record(z.string(), z.json())),
  emptyKinds: z.array(z.strictObject({ kind: z.string(), state: z.literal('no-producer-declared') })),
  needsAgent: z.array(z.strictObject({ kind: z.string(), fields: words })),
  errors: z.array(z.record(z.string(), z.json())),
  skipped: z.array(z.record(z.string(), z.json())),
});
const confirmedPlanView = planView.extend({
  planDigest: z.string(),
  executor: z.strictObject({ agent: z.string().nullable(), model: z.string().nullable(), reasoning: z.string().nullable() }),
});
const fillState = z.looseObject({ state: z.enum(['idle', 'running', 'paused', 'stopped', 'done', 'failed']) }).catchall(z.json());
const runView = z.looseObject({
  runId: z.string(), state: z.string(), phase: z.enum(RUN_PHASES),
  final: z.boolean(), revision: z.int(),
}).catchall(z.json());

const selectionOptions: readonly CliValue[] = [
  { name: 'kind', type: 'strings', path: ['selected'], help: 'Kinds to fill, comma separated' },
  { name: 'vertex', type: 'string', help: 'Rewrite only this entity, in kind:key form' },
  { name: 'pluginsOnly', type: 'boolean', help: 'Run deterministic producers only' },
];
const pressOptions: readonly CliValue[] = [
  { name: 'agent', type: 'string', help: 'Agent ID for this run' },
  { name: 'model', type: 'string', help: 'Model for this run' },
  { name: 'reasoning', type: 'string', help: 'Reasoning level for this run' },
  { name: 'tokenCap', type: 'integer', help: 'Hard token cap' },
  { name: 'maxUnits', type: 'integer', help: 'Maximum number of planned units' },
  { name: 'retries', type: 'integer', help: 'Retries per unit generation' },
  { name: 'language', type: 'string', help: 'Page language (en or ru)' },
];
const runArgument = { name: 'run', type: 'string', required: true, help: 'Fill run ID' } as const;
const permission = 'fill' as const;
const audiences = ['published'] as const;
const publication = (context: OperationContext, allowPending = false) => {
  const refusal = context.graphReadRefusal?.();
  return refusal === undefined || (allowPending && refusal.retryable)
    ? undefined : failure('CATALOGUE_UNAVAILABLE', refusal.message, undefined, refusal.retryable);
};
const answer = (value: unknown) => ({ isError: false, answer: value });

async function resolveTargets(product: FillOperations, selected: readonly string[] | undefined, pluginsOnly: boolean, vertex: string | undefined, signal?: AbortSignal, retries?: number) {
  const targets = await product.resolveFillTargets(selected, pluginsOnly, vertex, signal, retries);
  if (targets === undefined) return { refusal: failure('FILL_CONFLICT', join(product.folder, KINDS_FILE) + ':1: the graph holds no published catalogue.') };
  if (!targets.ok) return { refusal: failure('INVALID_ARGUMENT', targets.message, vertex === undefined ? '/selected' : '/vertex') };
  return { targets: targets.targets, plan: targets.plan, revision: targets.revision };
}

const plan = operation({
  id: 'fill.plan', command: ['fill', 'plan'], method: 'POST', path: '/api/fill-plans', permission, audiences,
  help: 'Plan a fill and show its dependencies', example: 'madarch fill plan --kind doc.term --json',
  input: z.strictObject({ ...selection, ...pressSettings }), output: z.strictObject({ plan: confirmedPlanView }),
  options: [...selectionOptions, ...pressOptions],
  errors: ['CATALOGUE_UNAVAILABLE', 'FILL_CONFLICT'],
  async run(context, input, { signal }) {
    const blocked = publication(context);
    if (blocked !== undefined) return blocked;
    const product = context.fill!;
    const { selected, vertex, pluginsOnly = false, model, reasoning, tokenCap, maxUnits, retries, ...options } = input;
    try {
      return answer({ plan: await product.fillPlan(selected, pluginsOnly, signal, vertex, {
        ...options, model: model ?? undefined, reasoning: reasoning ?? undefined, tokenCap: tokenCap ?? undefined,
        maxUnits: maxUnits ?? undefined, retries: retries ?? undefined,
      }) });
    } catch (error) {
      if (error instanceof FillPlanConflict) return failure('FILL_CONFLICT', error.message);
      if (error instanceof InvalidFillSelection) return failure('INVALID_ARGUMENT', error.message, vertex === undefined ? '/selected' : '/vertex');
      throw error;
    }
  },
});

function refuseStart(started: Extract<Awaited<ReturnType<FillOperations['startFill']>>, { started: false }>) {
  if (started.planChanged) {
    return failure('FILL_PLAN_CHANGED', started.message, '/planDigest', false, 'Preview the current fill plan and confirm it again.');
  }
  return failure(started.message.includes('to an agent, and none is chosen') ? 'FILL_AGENT_REQUIRED' : 'FILL_CONFLICT', started.message);
}

const start = operation({
  id: 'fill.start', command: ['fill', 'start'], method: 'POST', path: '/api/fill-runs', successStatus: 202, permission, audiences,
  help: 'Queue one fill and return its run ID', example: 'madarch fill start --kind doc.term --json',
  input: z.strictObject({
    ...selection, ...pressSettings, expectAgent: choice, planDigest: text.optional(),
  }),
  output: z.strictObject({ runId: text, fill: fillState, order: words.optional(), vertex: text.optional(), plan: z.union([confirmedPlanView, planView]).optional() }),
  options: [
    ...selectionOptions,
    ...pressOptions,
    { name: 'planDigest', type: 'string', help: 'Confirm a previously previewed fill plan' },
  ],
  errors: ['CATALOGUE_UNAVAILABLE', 'FILL_CONFLICT', 'FILL_AGENT_REQUIRED', 'FILL_PLAN_CHANGED'],
  async run(context, input, { signal }) {
    const blocked = publication(context, true);
    if (blocked !== undefined) return blocked;
    const product = context.fill!;
    const { selected, vertex, pluginsOnly = false, model, reasoning, tokenCap, maxUnits, retries, planDigest, ...options } = input;
    if (planDigest !== undefined) {
      const started = await product.startFill({
        ...options, selected, vertex, pluginsOnly, planDigest, signal, model: model ?? undefined, reasoning: reasoning ?? undefined,
        tokenCap: tokenCap ?? undefined, maxUnits: maxUnits ?? undefined, retries: retries ?? undefined,
      });
      if (!started.started) return refuseStart(started);
      return answer({ runId: started.runId, fill: started.fill, order: started.plan?.selectedKinds, vertex, plan: started.plan });
    }
    let scope;
    try {
      scope = selected === undefined && vertex === undefined && !pluginsOnly
        ? undefined : await resolveTargets(product, selected, pluginsOnly, vertex, signal, retries ?? undefined);
    } catch (error) {
      const unavailable = publication(context);
      if (unavailable !== undefined && !signal?.aborted) return unavailable;
      if (error instanceof FillPlanConflict) return failure('FILL_CONFLICT', error.message);
      throw error;
    }
    if (scope?.refusal !== undefined) return scope.refusal;
    const requested = scope?.targets?.entries.filter(entry => entry.reason === 'requested').map(entry => entry.kind);
    const started = await product.startFill({
      ...options, pluginsOnly, model: model ?? undefined, reasoning: reasoning ?? undefined,
      tokenCap: tokenCap ?? undefined, maxUnits: maxUnits ?? undefined, retries: retries ?? undefined, selected,
      targetRevision: scope?.revision,
      targets: scope?.targets === undefined ? undefined : { kinds: scope.targets.order, requested: selected ?? requested, vertex: scope.targets.vertex, pluginsOnly },
    });
    if (!started.started) return refuseStart(started);
    return answer({ runId: started.runId, fill: started.fill, order: started.updatedPreparation?.order ?? scope?.targets?.order, vertex: scope?.targets?.vertex, plan: started.updatedPreparation?.plan ?? scope?.plan });
  },
});

const list = operation({
  id: 'fill.list', command: ['fill', 'list'], method: 'GET', path: '/api/fill-runs', permission, audiences,
  help: 'List runs of this product', example: 'madarch fill list --json',
  input: z.strictObject({}), output: z.strictObject({ runs: z.array(runView) }), errors: ['CATALOGUE_UNAVAILABLE'],
  async run(context) {
    return publication(context) ?? answer({ runs: await context.fill!.fillRuns() });
  },
});

const show = operation({
  id: 'fill.show', command: ['fill', 'show'], method: 'GET', path: '/api/fill-runs/:run', permission, audiences,
  help: 'Show the durable status of one fill run', example: 'madarch fill show run-example --json', argument: runArgument,
  input: z.strictObject({ run: text }), output: z.strictObject({ run: runView.extend({ steps: z.array(fillStepView), runnableCount: z.int().nonnegative(), planningClosed: z.boolean(), stepCounters }) }),
  errors: ['CATALOGUE_UNAVAILABLE', 'TARGET_UNAVAILABLE'],
  async run(context, input) {
    const blocked = publication(context);
    if (blocked !== undefined) return blocked;
    const [run] = await context.fill!.fillRuns(input.run);
    return run === undefined ? failure('TARGET_UNAVAILABLE', 'This product holds no such fill run.', '/run') : answer({ run });
  },
});

const status = operation({
  id: 'fill.status', command: ['fill', 'status'], method: 'GET', path: '/api/fill-runs/:run/status', permission, audiences,
  help: 'Read the lifecycle of one fill run', example: 'madarch fill status run-example --json', argument: runArgument,
  input: z.strictObject({ run: text }),
  output: z.strictObject({ run: z.strictObject({
    runId: text, state: text, phase: z.enum(RUN_PHASES), final: z.boolean(), revision: z.int(),
    startedAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  }) }),
  errors: ['CATALOGUE_UNAVAILABLE', 'TARGET_UNAVAILABLE'],
  async run(context, input) {
    const blocked = publication(context);
    if (blocked !== undefined) return blocked;
    const run = await context.fill!.fillRunStatus(input.run);
    return run === null ? failure('TARGET_UNAVAILABLE', 'This product holds no such fill run.', '/run') : answer({ run });
  },
});

const changes = operation({
  id: 'fill.changes', command: ['fill', 'changes'], method: 'GET', path: '/api/fill-runs/:run/changes', permission, audiences,
  help: 'Page through the recorded changes of one fill step',
  example: `madarch fill changes run-example --step '["plugin-turns","disk:code.file"]' --json`,
  argument: runArgument, query: { step: 'string', cursor: 'string', limit: 'integer' },
  options: [
    { name: 'step', type: 'string', help: 'Step key as shown by fill show' },
    { name: 'cursor', type: 'string', help: 'Continue the previous page' },
    { name: 'limit', type: 'integer', help: 'Maximum changes per page (1–100, default 50)' },
  ],
  input: z.strictObject({
    run: text, step: text, cursor: z.string().min(1).max(80).optional(), limit: z.int().min(1).max(100).optional(),
  }),
  output: fillStepChangePage,
  errors: ['CATALOGUE_UNAVAILABLE', 'TARGET_UNAVAILABLE', 'CURSOR_STALE'],
  async run(context, input) {
    const blocked = publication(context);
    if (blocked !== undefined) return blocked;
    const page = await context.fill!.fillRunStepChanges(input.run, input.step, input.cursor, input.limit);
    if (page === null) return failure('TARGET_UNAVAILABLE', 'This product holds no such fill run step.', '/step');
    if (page === 'stale') return failure('CURSOR_STALE', 'The step change list has changed. Read it again from the first page.', '/cursor');
    return answer(page);
  },
});

const controlResult = { ok: z.literal(true), runId: text };
function controlled(result: { ok: true } | { ok: false; status: number; message: string }) {
  return result.ok ? answer(result) : failure(
    result.status === 404 ? 'TARGET_UNAVAILABLE' : result.status === 400 ? 'INVALID_ARGUMENT' : result.status === 503 ? 'CATALOGUE_UNAVAILABLE' : 'FILL_CONFLICT',
    result.message,
  );
}
const controlErrors = ['CATALOGUE_UNAVAILABLE', 'TARGET_UNAVAILABLE', 'FILL_CONFLICT'] as const;
const control = (name: 'pause' | 'stop') => operation({
  id: `fill.${name}`, command: ['fill', name], method: 'POST', path: `/api/fill-runs/:run/${name}`, permission, audiences,
  help: name === 'pause' ? 'Pause a running fill at its next boundary' : 'Stop a fill and keep its published records',
  example: `madarch fill ${name} run-example${name === 'stop' ? ' --confirm' : ''}`,
  argument: runArgument, options: name === 'stop' ? [{ name: 'confirm', type: 'boolean', help: 'Confirm stopping this run' }] : [],
  input: z.strictObject(name === 'stop' ? { confirm: z.boolean().optional() } : {}),
  output: z.strictObject(controlResult), errors: controlErrors,
  async run(context, input, { params }) {
    const blocked = publication(context);
    if (blocked !== undefined) return blocked;
    if (name === 'stop' && (!('confirm' in input) || input.confirm !== true)) {
      return failure('FILL_CONFLICT', 'Stopping this run requires confirmation. Its published records stay.', '/confirm');
    }
    return controlled(await context.fill!.controlFillRun(params.run!, name));
  },
});

const resume = operation({
  id: 'fill.resume', command: ['fill', 'resume'], method: 'POST', path: '/api/fill-runs/:run/resume', successStatus: 202,
  permission, audiences, help: 'Add budget and continue a paused fill', example: 'madarch fill resume run-example --add-tokens 1000',
  argument: runArgument, options: [
    { name: 'addTokens', type: 'integer', help: 'New tokens to add to the soft pause threshold (input, output and cache writes)' },
    { name: 'revision', type: 'integer', help: 'Run revision this request was made against' },
  ],
  input: z.strictObject({ addTokens: z.int().positive(), revision: z.int().nonnegative().optional() }),
  output: z.strictObject({ ...controlResult, applied: z.boolean(), afterTokens: z.int().nullable() }), errors: controlErrors,
  async run(context, input, { params }) {
    return publication(context) ?? controlled(await context.fill!.resumeFillRun(params.run!, input));
  },
});

const partial = operation({
  id: 'fill.finish-partial', command: ['fill', 'finish-partial'], method: 'POST', path: '/api/fill-runs/:run/finish-partial',
  permission, audiences, help: 'Finish a paused fill with its published records', example: 'madarch fill finish-partial run-example',
  argument: runArgument, input: z.strictObject({}),
  output: z.strictObject({ ...controlResult, state: z.literal('completed_partial'), skipped: words }),
  errors: controlErrors,
  async run(context, _input, { params }) {
    return publication(context) ?? controlled(await context.fill!.finishFillRunPartial(params.run!));
  },
});

export const fillOperations = [plan, start, list, show, status, changes, control('pause'), resume, control('stop'), partial];
