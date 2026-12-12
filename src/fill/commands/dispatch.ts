import { z } from 'zod';
import { endpointKindNames, type FieldContract, type GraphContract } from '../../graph/contract.js';
import { catalogueFields, inputSchema } from '../../graph/door-contract.js';
import { graphRef } from '../../graph/read-reference-argument.js';
import { evidenceFormat, type CommandDefinition, type UnitToolAnswer } from './types.js';

import type { CommandName, FillCommandPort } from './port.js';

interface Command {
  readonly definition: CommandDefinition;
  readonly request: z.ZodType;
}

const positive = z.int().positive();
const nonempty = z.string().min(1);
const prose = nonempty.trim().refine(value => value !== '' && Buffer.byteLength(value) <= 1024, '1–1024 UTF-8 bytes')
  .meta({ minLength: 1, maxLength: 1024 });
const citation = z.strictObject({
  target: graphRef.describe('The immutable pinned-text target: evidenceBase.target from madarch graph text, never a bare uid'),
  path: nonempty.describe('The pinned source path: evidenceBase.path').optional(),
  commit: nonempty.describe('The pinned commit: evidenceBase.commit').optional(),
  digest: nonempty.describe('The content digest: evidenceBase.digest').optional(),
  lineStart: positive.describe('First cited line, counted from 1'),
  lineEnd: positive.describe('Last cited line, inclusive'),
}).describe(evidenceFormat);
const rows = <Schema extends z.ZodType>(schema: Schema) => z.array(schema).min(1).max(20);
const relationRef = { from: graphRef, to: graphRef };
const task = [
  z.strictObject({ status: z.literal('complete') }),
  z.strictObject({ status: z.literal('partial'), cause: prose }),
  z.strictObject({ status: z.literal('inapplicable'), searched: prose, evidence: z.array(citation).min(1).max(10) }),
] as const;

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
  const primary = port.primary === undefined ? undefined : contract.vertex.find(kind => kind.name === port.primary?.kind);
  if (port.primary !== undefined && primary === undefined) throw new Error('The fill plan does not name a declared vertex kind.');
  if (primary !== undefined) {
    const keys = granted(primary.fields, primary.key);
    const values = granted(primary.fields, port.primary!.fields).filter(field => !primary.key.includes(field.name));
    const parentRoles = primary.keyEdges ?? [];
    const parents = z.strictObject(Object.fromEntries(parentRoles.map(role => [role.role, graphRef])));
    const required = requiredEntityRelations(contract, primary.name, port.relations);
    const nested = required.map(({ kind, sides, fields }) => z.strictObject({
      kind: z.literal(kind.name),
      side: sides.length === 1 ? z.literal(sides[0]!) : z.enum(['from', 'to']),
      target: graphRef,
      ...(kind.repeats ? { discriminator: nonempty } : {}),
      values: catalogueFields(contract, fields, false).optional(),
      evidence: citation.optional(),
    }));
    const nestedRows = nested.length === 0 ? {} : {
      requiredRelations: rows(nested.length === 1 ? nested[0]! : z.discriminatedUnion('kind', [nested[0]!, ...nested.slice(1)]))
        .optional().describe('Only mandatory non-key relations granted to this unit. The row occupies side; target identifies the other end that must stand at commit. Evidence defaults to this row’s citation. Supply the mandatory links when creating a new entity.'),
    };
    const row = z.strictObject({
      key: catalogueFields(contract, keys, true),
      ...(parentRoles.length === 0 ? {} : { keyEdges: parents }),
      values: catalogueFields(contract, values, false).optional(),
      evidence: citation,
      ...nestedRows,
    });
    add('put_entities', `Publish 1–20 entities of ${primary.name}. Supply each declared key and cite exact immutable lines. Read each row's status and correct rejected rows. ${evidenceFormat}`,
      z.strictObject({ entities: rows(row) }), z.strictObject({ entities: rows(z.unknown()) }), [...keys, ...values, ...required.flatMap(relation => relation.fields)]);
  }
  const relations = contract.edge.flatMap(kind => {
    const grant = port.relations.find(one => one.kind === kind.name);
    return grant === undefined ? [] : [{ kind, fields: granted(kind.fields, grant.fields) }];
  });
  if (relations.length !== new Set(port.relations.map(grant => grant.kind)).size) {
    throw new Error('The fill plan names an undeclared relation kind.');
  }
  if (relations.length > 0) {
    const byKind = relations.map(({ kind, fields }) => z.strictObject({
      kind: z.literal(kind.name), ...relationRef,
      ...(kind.repeats ? { discriminator: nonempty } : {}),
      values: catalogueFields(contract, fields, false).optional(), evidence: citation,
    }));
    add('put_relations', `Publish 1–20 declared relations between visible entities. Use a discriminator for repeating edges and cite exact lines. ${evidenceFormat}`,
      z.strictObject({ relations: rows(byKind.length === 1 ? byKind[0]! : z.discriminatedUnion('kind', [byKind[0]!, ...byKind.slice(1)])) }),
      z.strictObject({ relations: rows(z.unknown()) }), relations.flatMap(relation => relation.fields));
  }
  if (port.canRetract) {
    const schema = z.strictObject({
      entities: rows(graphRef).optional(),
      relations: rows(z.strictObject({ kind: nonempty, ...relationRef, discriminator: nonempty.optional() })).optional(),
    });
    const request = z.strictObject({ entities: rows(z.unknown()).optional(), relations: rows(z.unknown()).optional() });
    add('retract_facts', 'Hold 1–20 withdrawals of this producer’s retained facts. The total includes both lists. A partial or stopped unit applies no withdrawals.',
      schema, request.refine(value => {
        const count = (value.entities?.length ?? 0) + (value.relations?.length ?? 0);
        return count > 0 && count <= 20;
      }));
  }
  if (port.canAsk) {
    add('open_question', 'Ask a person a free-text question about a visible entity. A repeated question returns the standing UID; one attempt can open up to ten new questions.',
      z.strictObject({ target: graphRef, question: prose, reason: z.enum(['confirm_fact', 'clarify_scope', 'missing_context', 'conflict']).optional() }));
  }
  add('report_problem', 'Report an unreadable source place through its visible graph reference and a 1-based line. Describe the problem in plain text.',
    z.strictObject({ place: z.strictObject({ target: graphRef, line: positive, column: positive.optional() }), message: prose }));
  add('finish_fill', 'State the unit end. Use partial with its cause when scope remains unread. Use inapplicable with searched scope and citations when a complete search found no instance.',
    z.discriminatedUnion('status', task));
  let previous = Promise.resolve();
  return {
    definitions: [...commands.values()].map(command => command.definition),
    async call(name: string, input: unknown): Promise<UnitToolAnswer> {
      const command = commands.get(name as CommandName);
      const _meta = { catalogueRevision: port.revision, truncated: false };
      const request = command?.request.safeParse(input);
      if (request === undefined || !request.success) {
        const issue = request?.error?.issues.find(one => one.code === 'unrecognized_keys') ?? request?.error?.issues[0];
        const parts = issue === undefined ? [] : issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
        const pointer = parts.map(part => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
        return { isError: true, answer: { error: {
          code: 'INVALID_ARGUMENT',
          message: `The arguments do not match the command${issue === undefined ? '' : `: ${issue.message}`}`,
          fixHint: `${name === 'put_entities' || name === 'put_relations' ? `${evidenceFormat} ` : ''}Run madarch fill describe for every required field and bound.`,
          path: pointer ? `/${pointer}` : '', retryable: false,
        }, _meta } };
      }
      const current = previous.then(() => port.execute(name as CommandName, request.data));
      previous = current.then(() => undefined, () => undefined);
      const result = await current;
      return 'error' in result
        ? { isError: true, answer: { ...result, _meta } }
        : { isError: false, answer: { data: result, _meta } };
    },
  };
}
