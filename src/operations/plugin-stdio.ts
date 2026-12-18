import { z } from 'zod';
import { byCodePoint } from '../model/order.js';
import { withSpan } from '../obs/trace.js';
import { ContractRefusal } from '../plugin/results.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { type GraphAnswerer, type PluginHostOptions } from '../plugin/host.js';
import {
  PluginEntityRef, PluginKeyValues, PluginVertexResult, PluginEdgeResult, PluginFactsOperation,
  PluginFactsGroup, PluginPrecondition, PluginSubjectRevision, PluginReconciliationCoverage, PluginReadResult,
} from '../plugin/data-schemas.js';
import { graphReadsOf, type PluginRights, type PluginGraphRead } from '../plugin/protocol.js';
import { sharedPluginSchema } from '../plugin/shared-schemas.js';
import { failure, operation, type OperationContext } from './contract.js';

const name = z.string().min(1);
const position = z.int().min(1);
const entity = sharedPluginSchema(PluginEntityRef);
const key = sharedPluginSchema(PluginKeyValues);
const keyEdges = z.record(name, entity);
export const graphValueInput = z.strictObject({ kind: name, key, keyEdges: keyEdges.optional(), field: name });
const graphPage = z.strictObject({ after: z.string().optional(), limit: position.max(1000).optional() });
const graphAddress = z.strictObject({ kind: name, key, keyEdges: keyEdges.optional(), label: z.string() });
const edgeAddress = z.strictObject({
  kind: name, from: graphAddress.optional(), to: graphAddress.optional(), discriminator: z.string().optional(),
});
const removedEnd = z.strictObject({
  edge: edgeAddress, from: graphAddress, to: graphAddress, removed: z.array(z.enum(['from', 'to'])),
});
const unevidencedAssertion = z.strictObject({ entity: graphAddress, field: name, producer: name, assertion: z.string() });
export type PluginGraphPageRequest = z.output<typeof graphPage>;
export type PluginGraphAddress = z.output<typeof graphAddress>;
export type PluginGraphRemovedEnd = z.output<typeof removedEnd>;
export type PluginGraphUnevidencedAssertion = z.output<typeof unevidencedAssertion>;

const ownFactsInput = z.strictObject({
  scope: z.strictObject({ parent: entity.optional(), repository: name.optional(), commit: name.optional() }),
});
export const ownFactsOutput = z.strictObject({
  vertices: z.array(sharedPluginSchema(PluginVertexResult)),
  edges: z.array(sharedPluginSchema(PluginEdgeResult)),
  revisions: z.array(sharedPluginSchema(PluginSubjectRevision)).optional(),
  coverage: sharedPluginSchema(PluginReconciliationCoverage).optional(),
  withdrawnEvidenceTargets: z.array(z.union([entity, z.strictObject({ target: entity, source: entity.optional() })])).optional(),
  evidenceSupport: z.strictObject({ kind: name, edgeKind: name, direction: z.enum(['from', 'to']) }).optional(),
});
export type PluginGraphOwnFactsRequest = z.output<typeof ownFactsInput> & { unitId: string };
export type PluginGraphOwnFactsResult = z.output<typeof ownFactsOutput>;

const fileRead = z.strictObject({ repository: name, blob: name, from: position.optional(), to: position.optional() });
const fileContents = sharedPluginSchema(PluginReadResult);
export type PluginFileReadAsk = z.output<typeof fileRead>;
export type PluginFileContents = z.output<typeof fileContents>;

const terms = { key: name, contractVersion: name.optional() };
const factsImmediate = z.strictObject({
  ...terms, operation: sharedPluginSchema(PluginFactsOperation),
  preconditions: z.array(sharedPluginSchema(PluginPrecondition)).optional(),
});
const factsFinal = z.strictObject({
  ...terms, reconciliation: z.literal('final'), groups: z.array(sharedPluginSchema(PluginFactsGroup)).min(1),
});
export const factsInput = z.union([factsImmediate, factsFinal]);
const written = z.int().min(0);
const receiptEntity: z.ZodType = z.strictObject({
  kind: name, key, uid: z.string().optional(),
  keyEdges: z.record(name, z.lazy(() => receiptEntity)).optional(),
});
const blocker = z.strictObject({
  subject: receiptEntity, role: name, edge: name, child: name, reason: z.enum(['restrict', 'dependency']), counterpart: receiptEntity.optional(),
});
const writeRefusal = z.enum(['FACTS_REFUSED', 'REQUIRED_PARENT', 'PARENT_DELETE_RESTRICTED', 'MISSING_ENDPOINT']);
const finalReceipt = z.strictObject({ groups: z.array(z.discriminatedUnion('status', [
  z.strictObject({ key: name, status: z.literal('applied'), written }),
  z.strictObject({ key: name, status: z.literal('deferred'), blockers: z.array(blocker) }),
])) });

export interface PluginOperationScope {
  readonly unitId: string;
  readonly active: () => boolean;
  readonly graph?: Partial<GraphAnswerer>;
  readonly rights?: PluginRights;
  readonly readFile?: (input: PluginFileReadAsk) => Promise<PluginFileContents>;
  readonly writer?: () => PluginHostOptions['operations'];
  readonly finalReconciliation: boolean;
}

const readable = {
  stdio: {}, audiences: ['plugin'], permission: 'plugin-read',
} as const;

function graphBinding(context: OperationContext, member: PluginGraphRead): boolean {
  return context.plugin?.graph?.[member] !== undefined && graphReadsOf(context.plugin.rights).includes(member);
}

function success(answer: unknown): UnitToolAnswer {
  return { answer, isError: false };
}

export const pluginStdioOperations = [
  operation({
    ...readable, id: 'graph.ownFacts', help: 'Read this producer’s facts and revision positions',
    example: '{"scope":{}}', input: ownFactsInput, output: ownFactsOutput,
    authorize: context => graphBinding(context, 'ownFacts'),
    async run({ plugin }, input) {
      return success(await plugin!.graph!.ownFacts!({ unitId: plugin!.unitId, ...input }));
    },
  }),
  operation({
    ...readable, id: 'graph.files', help: 'Find files by path pattern in the permitted snapshots',
    example: '{"pattern":"**/*.sql"}',
    input: z.strictObject({ pattern: name, paths: z.array(name).optional() }),
    output: z.strictObject({ files: z.array(entity) }),
    authorize: context => graphBinding(context, 'files'),
    async run({ plugin }, { pattern, paths }) {
      return success({ files: await plugin!.graph!.files!(pattern, undefined, paths) });
    },
  }),
  operation({
    ...readable, id: 'graph.value', help: 'Read one graph field by entity key',
    example: '{"kind":"code.file","key":{"path":"schema.sql"},"field":"content"}',
    input: graphValueInput,
    output: z.strictObject({ value: z.json() }),
    authorize: context => graphBinding(context, 'value'),
    async run({ plugin }, { kind, key, keyEdges, field }) {
      return success({ value: await plugin!.graph!.value!(kind, key, field, keyEdges) });
    },
  }),
  operation({
    ...readable, id: 'graph.removedEnds', help: 'Read one page of edges with removed ends',
    example: '{"limit":100}', input: graphPage,
    output: z.strictObject({ edges: z.array(removedEnd), next: name.optional() }),
    authorize: context => graphBinding(context, 'removedEnds'),
    async run({ plugin }, input) { return success(await plugin!.graph!.removedEnds!(input)); },
  }),
  operation({
    ...readable, id: 'graph.unevidenced', help: 'Read one page of assertions that lack required evidence',
    example: '{"limit":100}', input: graphPage,
    output: z.strictObject({ assertions: z.array(unevidencedAssertion), next: name.optional() }),
    authorize: context => graphBinding(context, 'unevidenced'),
    async run({ plugin }, input) { return success(await plugin!.graph!.unevidenced!(input)); },
  }),
  operation({
    ...readable, id: 'file.read', help: 'Read a blob from a repository the host grants',
    example: '{"repository":"example","blob":"blob-id","from":1,"to":10}',
    input: fileRead, output: fileContents, errors: ['SOURCE_UNAVAILABLE'],
    authorize: context => context.plugin?.readFile !== undefined,
    async run({ plugin }, input) {
      try {
        return success(await plugin!.readFile!(input));
      } catch {
        return failure('SOURCE_UNAVAILABLE', 'The host could not read the blob in the permitted repository.', '/blob');
      }
    },
  }),
  operation({
    id: 'facts.apply', stdio: { recordsOutput: true }, permission: 'plugin-write', audiences: ['plugin'],
    help: 'Apply an atomic operation or final reconciliation groups for the active producer',
    example: '{"key":"batch-1","operation":{"vertices":[]}}',
    input: factsInput, output: z.union([written, finalReceipt]),
    outputFor: input => 'reconciliation' in input ? finalReceipt : written,
    errors: ['REVISION_CONFLICT', ...writeRefusal.options],
    authorize: context => context.plugin?.writer?.() !== undefined,
    async run({ plugin }, input) {
      return await withSpan('plugin.operation.apply', { 'madarch.unit': plugin!.unitId }, async span => {
        const writer = plugin!.writer!()!;
        const final = 'reconciliation' in input;
        const operations = final ? input.groups.map(group => group.operation) : [input.operation];
        span.setAttribute('madarch.operation.reconciliation', final ? 'final' : 'immediate');
        span.setAttribute('madarch.operation.vertex_fields', JSON.stringify(operations.flatMap(operation =>
          (operation.vertices ?? []).map(vertex => ({ kind: vertex.kind, fields: Object.keys(vertex.values ?? {}).sort(byCodePoint) })))));
        span.setAttribute('madarch.operation.edge_fields', JSON.stringify(operations.flatMap(operation =>
          (operation.edges ?? []).map(edge => ({ kind: edge.kind, fields: Object.keys(edge.values ?? {}).sort(byCodePoint) })))));
        try {
          if (final && (!plugin!.finalReconciliation || writer.applyFinal === undefined)) {
            span.setAttribute('madarch.operation.outcome', 'refused');
            return failure('OPERATION_UNAVAILABLE', 'Final reconciliation requires the barrier in the unit plan.');
          }
          const result = final
            ? await writer.applyFinal!(plugin!.unitId, input.key, input.groups, input.contractVersion)
            : await writer.apply(plugin!.unitId, input.key, input.operation, input.preconditions, input.contractVersion);
          span.setAttribute('madarch.operation.outcome', 'answered');
          return success(result);
        } catch (error) {
          span.setAttribute('madarch.operation.outcome', 'failed');
          if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'REVISION_CONFLICT') {
            return failure('REVISION_CONFLICT', 'The fact revision changed. Read the producer’s facts again and replan.', undefined, true);
          }
          if (error instanceof ContractRefusal) return failure('FACTS_REFUSED', error.message);
          if (error instanceof Error && 'code' in error) {
            const code = writeRefusal.safeParse(error.code);
            if (code.success) return failure(code.data, error.message);
          }
          throw error;
        }
      });
    },
  }),
] as const;
