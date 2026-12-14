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
export const fillStepView = z.strictObject({
  stepKey: z.string(), stage: z.string(), plugin: z.string().nullable(), kind: z.string().nullable(),
  dependsOn: words,
  state: z.enum(['pending', 'ready', 'waiting', 'running', 'settled']),
  outcome: fillStepOutcome.nullable(),
  reuse: z.strictObject({ runId: z.string(), outcome: fillStepOutcome, generation: z.int().positive() }).nullable(),
  wait: z.strictObject({ reason: z.string() }).nullable(),
  addedCheck: z.strictObject({ bySteps: words, reason: z.string() }).nullable(),
  changes: z.strictObject({
    availability: z.enum(['unavailable', 'partial', 'complete']),
    created: z.array(vertexChange), updated: z.array(vertexChange), retired: z.array(vertexChange),
  }),
  attempt: z.int().nonnegative(), attemptLimit: z.int().positive(), attemptReason: z.string().nullable(),
});
export type FillStep = z.infer<typeof fillStepView>;
export type FillStepOutcome = z.infer<typeof fillStepOutcome>;
export type FillStepObservation = Omit<FillStep, keyof FillStepDefinition | 'stepKey' | 'dependsOn' | 'attemptLimit'>;

/** Stable stage roots and their prerequisites, saved with a confirmed plan before execution. */
export interface FillStepDefinition {
  readonly stage: string;
  readonly id: string;
  readonly plugin: string | null;
  readonly kind: string | null;
  readonly after: readonly string[];
  readonly addedCheck?: { readonly by: readonly string[]; readonly reason: string };
}
