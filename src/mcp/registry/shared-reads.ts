import { inputSchema } from '../../graph/door-contract.js';
import { sharedReadRequests } from '../read-arguments.js';

export const sharedReadDefinitions = Object.entries(sharedReadRequests).map(([name, { schema, description }]) => ({
  name, description, inputSchema: inputSchema(schema, undefined, false, true), annotations: { readOnlyHint: true, destructiveHint: false },
}));
