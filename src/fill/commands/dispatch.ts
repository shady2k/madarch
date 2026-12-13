import { z } from 'zod';
import { endpointKindNames, type FieldContract, type GraphContract } from '../../graph/contract.js';
import { inputSchema } from '../../graph/door-contract.js';
import { graphRef } from '../../graph/read-reference-argument.js';
import { type CommandDefinition, type UnitToolAnswer } from './types.js';

import type { CommandName, FillCommandPort } from './port.js';

interface Command {
  readonly definition: CommandDefinition;
  readonly request: z.ZodType;
}

const positive = z.int().positive();
const nonempty = z.string().min(1);
const prose = nonempty.trim().refine(value => value !== '' && Buffer.byteLength(value) <= 1024, '1–1024 UTF-8 bytes')
  .meta({ minLength: 1, maxLength: 1024 });
function granted(fields: readonly FieldContract[], names: readonly string[]): readonly FieldContract[] {
  return fields.filter(field => names.includes(field.name));
}

function fieldsUsed(fields: readonly FieldContract[], contract: GraphContract): GraphContract['valueTypes'] {
  const names = new Set(fields.flatMap(field => field.valueType === undefined ? [] : [field.valueType]));
  return Object.fromEntries(Object.entries(contract.valueTypes ?? {}).filter(([name]) => names.has(name)));
}

/** Match the graph minimum on the same endpoint that the entity row occupies. */
export function requiredEntityRelations(contract: GraphContract, primary: string, relations: FillCommandPort['relations']) {
  const keyEdges = new Set(contract.vertex.flatMap(vertex => (vertex.keyEdges ?? []).map(role => role.edge)));
  return contract.edge.flatMap(kind => {
    const grant = relations.find(entry => entry.kind === kind.name);
    if (grant === undefined || keyEdges.has(kind.name)) return [];
    const sides = (['from', 'to'] as const).filter(side => {
      const bound = kind.cardinality[side === 'from' ? 'to' : 'from'];
      return (bound === 'one' || bound === 'some') && endpointKindNames(kind[side], contract.vertex).includes(primary) &&
        (grant.ends === undefined || grant.ends.some(pair => pair[side] === primary));
    });
    return sides.length === 0 ? [] : [{ kind, sides, fields: granted(kind.fields, grant.fields) }];
  });
}

/** Freeze one set of definitions for the attempt. Validate a batch envelope before admitting its rows independently. */
export function fillCommands(port: FillCommandPort) {
  const commands = new Map<CommandName, Command>();
  const { contract } = port;
  function add(name: CommandName, description: string, schema: z.ZodType, request = schema, fields: readonly FieldContract[] = []) {
    commands.set(name, {
      definition: { name, description, inputSchema: inputSchema(schema, fieldsUsed(fields, contract), true, true) },
      request,
    });
  }
  if (port.canAsk) {
    add('open_question', 'Ask a person a free-text question about a visible entity. A repeated question returns the standing UID; one attempt can open up to ten new questions.',
      z.strictObject({ target: graphRef, question: prose, reason: z.enum(['confirm_fact', 'clarify_scope', 'missing_context', 'conflict']).optional() }));
  }
  add('report_problem', 'Report an unreadable source place through its visible graph reference and a 1-based line. Describe the problem in plain text.',
    z.strictObject({ place: z.strictObject({ target: graphRef, line: positive, column: positive.optional() }), message: prose }));
  return {
    get: (name: CommandName) => commands.get(name),
    async execute(name: CommandName, input: unknown): Promise<UnitToolAnswer> {
      const result = await port.execute(name, input);
      const _meta = { catalogueRevision: port.revision, truncated: false };

      return 'error' in result
        ? { isError: true, answer: { ...result, _meta } }
        : { isError: false, answer: { data: result, _meta } };
    },
  };
}
