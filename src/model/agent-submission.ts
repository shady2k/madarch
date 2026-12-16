import { z } from 'zod';

export const FILL_ANSWER_SCHEMA_REVISION = 'attempt-submit-v1';

export const submissionInput = z.strictObject({
  vertices: z.array(z.json()).optional(),
  edges: z.array(z.json()).optional(),
  removals: z.array(z.json()).optional(),
  edgeRemovals: z.array(z.json()).optional(),
  problems: z.array(z.json()).optional(),
  end: z.json().optional(),
});
