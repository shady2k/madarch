/** The plan and run operations publish the same fill step contract. */
import { z } from 'zod';

const words = z.array(z.string());
export const fillStepOutcome = z.enum(['completed', 'unchanged', 'confirmed-empty', 'insufficient-evidence', 'inapplicable', 'question', 'failure']);
const vertexChange = z.strictObject({
  kind: z.string(), vertexUid: z.string(),
  journal: z.strictObject({
    runId: z.string(), unitId: z.string(), generation: z.int().positive(),
    operationUid: z.string(), assertionUid: z.string(),
  }),
});
export const fillStepChangeItem = z.strictObject({ type: z.enum(['created', 'updated', 'retired']), change: vertexChange });
export const fillStepChangePage = z.strictObject({ items: z.array(fillStepChangeItem), nextCursor: z.string().nullable() });
export type FillStepChangePage = z.infer<typeof fillStepChangePage>;
const fillForecast = z.union([
  z.strictObject({ state: z.literal('reuse') }),
  z.strictObject({ state: z.enum(['plan', 'unknown']), cause: z.string() }),
]);
export type FillForecast = z.infer<typeof fillForecast>;
export const submissionHistoryEntry = z.object({
  factId: z.string().min(1),
  index: z.int().nonnegative(),
  list: z.enum(['vertices', 'edges', 'removals', 'edgeRemovals', 'problems']),
  status: z.enum(['accepted', 'duplicate', 'held', 'rejected']),
});
export const fillStepView = z.strictObject({
  stepKey: z.string(), stage: z.string(), plugin: z.string().nullable(), kind: z.string().nullable(),
  dependsOn: words,
  order: z.int().nonnegative(), unitId: z.string(), generation: z.int().positive().optional(),
  questions: z.array(z.strictObject({ id: z.string(), quote: z.string(), address: z.string() })).optional(),
  submissionHistory: z.array(submissionHistoryEntry.extend({ generation: z.int().positive(), confirmationOrder: z.int().positive() })).optional(),
  failure: z.strictObject({ reason: z.string(), details: z.string() }).optional(),
  stopRepeatReason: z.string().optional(),
  checkResult: z.strictObject({ scope: z.string().optional(), reason: z.string().optional() }).optional(),
  executorType: z.enum(['agent', 'plugin', 'engine']).nullable(), model: z.string().optional(),
  state: z.enum(['pending', 'ready', 'waiting', 'running', 'settled']),
  outcome: fillStepOutcome.nullable(),
  forecast: fillForecast.optional(),
  reuse: z.strictObject({ runId: z.string(), outcome: fillStepOutcome, generation: z.int().positive() }).nullable(),
  wait: z.strictObject({ reason: z.string() }).nullable(),
  addedCheck: z.strictObject({ bySteps: words, reason: z.string() }).nullable(),
  changes: z.strictObject({
    availability: z.enum(['unavailable', 'partial', 'complete']),
    created: z.array(vertexChange), updated: z.array(vertexChange), retired: z.array(vertexChange),
    counts: z.strictObject({ created: z.int().nonnegative(), updated: z.int().nonnegative(), retired: z.int().nonnegative() }).optional(),
    items: z.array(fillStepChangeItem).optional(),
    nextCursor: z.string().optional(),
    truncatedTotal: z.int().nonnegative().optional(),
  }),
  attempt: z.int().nonnegative(), attemptLimit: z.int().positive(), attemptReason: z.string().nullable(),
});
export type FillStep = z.infer<typeof fillStepView>;
export type FillStepOutcome = z.infer<typeof fillStepOutcome>;
export type FillStepObservation = Omit<FillStep, keyof FillStepDefinition | 'stepKey' | 'dependsOn' | 'attemptLimit' | 'order' | 'unitId' | 'executorType'> & { executorType?: FillStep['executorType']; unitId?: string };

/** Stable stage roots and their prerequisites, saved with a confirmed plan before execution. */
export interface FillStepDefinition {
  readonly stage: string;
  readonly id: string;
  readonly plugin: string | null;
  readonly kind: string | null;
  readonly after: readonly string[];
  readonly addedCheck?: { readonly by: readonly string[]; readonly reason: string };
  readonly forecast?: FillForecast;
}
