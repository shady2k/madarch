import { z } from 'zod';
import { Type } from 'typebox';
import { PluginEdgeResult, PluginRemoval, PluginVertexResult } from '../plugin/data-schemas.js';
import { PluginUnitEnd, PluginUnitProblem } from '../plugin/protocol.js';
import { sharedPluginSchema } from '../plugin/shared-schemas.js';

export const FILL_ANSWER_SCHEMA_REVISION = 'attempt-submit-v1';

// A distinguishable malformed row still needs a receipt and a factId. Leave its
// validation to the submit handler so other rows in the same batch can commit.
export const submissionEnvelope = z.strictObject({
  vertices: z.array(z.json()).optional(),
  edges: z.array(z.json()).optional(),
  removals: z.array(z.json()).optional(),
  edgeRemovals: z.array(z.json()).optional(),
  problems: z.array(z.json()).optional(),
  end: z.json().optional(),
});

const factId = Type.Optional(Type.String({
  minLength: 1,
  description: 'The server-issued factId of a rejected row from an earlier submit. Omit on first submission.',
}));

const edge = sharedPluginSchema(Type.Object({ ...PluginEdgeResult.properties, factId }, {
  additionalProperties: false,
}));

export const submissionInput = submissionEnvelope.extend({
  vertices: z.array(sharedPluginSchema(Type.Object({ ...PluginVertexResult.properties, factId }, {
    additionalProperties: false,
  }))).optional(),
  edges: z.array(edge).optional(),
  removals: z.array(sharedPluginSchema(Type.Object({ ...PluginRemoval.properties, factId }, {
    additionalProperties: false,
  }))).optional(),
  edgeRemovals: z.array(edge).optional(),
  problems: z.array(sharedPluginSchema(Type.Object({ ...PluginUnitProblem.properties, factId }, {
    additionalProperties: false,
  }))).optional(),
  end: sharedPluginSchema(PluginUnitEnd).optional(),
});
