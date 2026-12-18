import { z } from 'zod';
import { evidenceExample } from '../fill/commands/types.js';
import { sharedReadRequests, type SharedReadTool } from '../graph/read-reference-argument.js';
import { failure, operation, readMeta, errorDetail, type OperationContext } from './contract.js';

const success = (data: z.ZodType) => z.strictObject({ data, _meta: readMeta });
const ref = z.strictObject({ uid: z.string() });
const field = z.strictObject({ field: z.string(), source: z.enum(['graph', 'pinned']), lines: z.number().optional(), citeable: z.boolean().optional() });
const records = z.array(z.record(z.string(), z.json()));
const names = z.array(z.string());
const counts = z.int().nonnegative();
const common = ['SOURCE_UNAVAILABLE', 'CURSOR_INVALID', 'CURSOR_STALE', 'ITEM_TOO_LARGE', 'TURN_CUT', 'CATALOGUE_UNAVAILABLE'] as const;
const target = ['UNKNOWN_KIND', 'AMBIGUOUS_TARGET', 'TARGET_UNAVAILABLE'] as const;

const read = (tool: SharedReadTool) => async (context: OperationContext, input: import('../graph/read-reference-argument.js').SharedReadInput<SharedReadTool>) => {
  const refusal = context.graphReadRefusal?.();
  if (refusal !== undefined) return failure('CATALOGUE_UNAVAILABLE', refusal.message, undefined, refusal.retryable);
  return await (await context.read!())(tool, input);
};

export const graphSchema = operation({
  id: 'graph.schema', stdin: true, command: ['graph', 'schema'], method: 'GET', path: '/api/graph/schema', permission: 'read', audiences: ['published'],
  delegation: { action: 'read' },
  input: sharedReadRequests.graph_overview.schema, run: read('graph_overview'), tool: 'graph_overview', errors: common,
  help: sharedReadRequests.graph_overview.description, example: 'madarch graph schema --include-empty',
  query: { kinds: 'strings', includeEmpty: 'boolean', limit: 'integer', cursor: 'string' },
  options: [
    { name: 'kind', type: 'strings', path: ['kinds'], help: 'Kind names whose declared fields should be shown' },
    { name: 'includeEmpty', type: 'boolean', help: 'Include kinds with no entities' },
    { name: 'limit', type: 'integer', help: 'Maximum kinds per page (1–100)' },
    { name: 'cursor', type: 'string', help: 'Continue the previous page' },
  ],
  output: success(z.strictObject({
    kinds: z.array(z.strictObject({
      kind: z.string(), label: z.string(), count: counts, description: z.string().optional(), relations: records.optional(),
      detail: z.record(z.string(), z.json()).optional(),
    })),
    total: counts,
  })),
});

export const graphSearch = operation({
  id: 'graph.search', command: ['graph', 'search'], method: 'GET', path: '/api/graph/search', permission: 'read', audiences: ['published'],
  delegation: { action: 'read' },
  input: sharedReadRequests.search_entities.schema, run: read('search_entities'), tool: 'search_entities', errors: common,
  help: sharedReadRequests.search_entities.description, example: 'madarch graph search "payment schedule" --limit 10',
  query: { query: 'string', mode: 'string', pathSuffix: 'string', kinds: 'strings', limit: 'integer', cursor: 'string', declaredOnly: 'boolean', includeCatalogue: 'boolean', lang: 'string' },
  argument: { name: 'query', type: 'string', help: 'Search phrase; omit it with a filter (--mode paths, --path-suffix, --kinds) to list', required: false }, stdin: true,
  options: [
    { name: 'kinds', type: 'strings', help: 'Comma-separated kind names' },
    { name: 'mode', type: 'string', help: 'Search all evidence (all) or list file paths (paths)' },
    { name: 'pathSuffix', type: 'string', help: 'File suffix to match in paths mode (requires --mode paths)' },
    { name: 'declaredOnly', type: 'boolean', help: 'Only kinds declared by the product' },
    { name: 'includeCatalogue', type: 'boolean', help: 'Include matches in the catalogue’s kind names and definitions' },
    { name: 'lang', type: 'string', help: 'Preferred language for graph text' },
    { name: 'limit', type: 'integer', help: 'Maximum hits (1–50)' },
    { name: 'cursor', type: 'string', help: 'Continue the previous page' },
  ],
  output: success(z.strictObject({
    hits: z.array(z.strictObject({
      ref, kind: z.string(), label: z.string(),
      match: z.strictObject({
        field: z.string(), preview: z.json().optional(), lineStart: z.number().optional(),
        lineEnd: z.number().optional(), assertionUid: z.string().nullable().optional(),
      }),
    })),
    textFields: z.record(z.string(), names), total: counts, kindCounts: z.record(z.string(), counts).optional(),
    coverage: z.strictObject({ graph: z.enum(['complete', 'partial']), sourceText: z.enum(['complete', 'partial', 'unavailable']), excludedReasons: names }),
  })),
});

export const graphShow = operation({
  id: 'graph.show', command: ['graph', 'show'], method: 'POST', path: '/api/graph/entities:lookup', permission: 'read', audiences: ['published'],
  delegation: { action: 'read' },
  input: sharedReadRequests.get_entities.schema, run: read('get_entities'), tool: 'get_entities', errors: [...common, ...target],
  help: sharedReadRequests.get_entities.description,
  example: `madarch graph show 155f9750-6f70-440f-97c3-950256355101\n\n${evidenceExample}`,
  argument: { name: 'uid', type: 'string', path: ['targets', 0, 'uid'], help: 'Entity UID', required: true }, stdin: true,
  options: [
    { name: 'include', type: 'strings', help: 'Comma-separated sections: fields, edges, backlinks, opinions, evidence' },
    { name: 'cursor', type: 'string', help: 'Continue the previous page' },
  ],
  output: success(z.strictObject({
    entities: z.array(z.strictObject({
      index: counts, ref, identity: z.record(z.string(), z.json()), label: z.string(), textFields: z.array(field),
      fields: records.optional(), edges: records.optional(), backlinks: records.optional(), opinions: records.optional(), evidence: records.optional(),
    })),
    missing: z.array(z.strictObject({ index: counts, error: errorDetail })),
  })),
});

export const graphText = operation({
  id: 'graph.text', command: ['graph', 'text'], method: 'POST', path: '/api/graph/text:read', permission: 'read', audiences: ['published'],
  delegation: { action: 'read' },
  input: sharedReadRequests.read_text.schema, run: read('read_text'), tool: 'read_text', errors: [...common, ...target, 'RANGE_INVALID', 'TEXT_CONFLICT'],
  help: sharedReadRequests.read_text.description,
  example: `madarch graph text 155f9750-6f70-440f-97c3-950256355101 --line-start 1 --line-end 1 --json\n\n${evidenceExample}`,
  argument: { name: 'uid', type: 'string', path: ['target', 'uid'], help: 'Entity UID', required: true }, stdin: true,
  options: [
    { name: 'field', type: 'string', help: 'Text field selector' },
    { name: 'lineStart', type: 'integer', help: 'First line, inclusive' },
    { name: 'lineEnd', type: 'integer', help: 'Last line, inclusive' },
    { name: 'cursor', type: 'string', help: 'Continue the previous page' },
  ],
  output: success(z.strictObject({
    ref, kind: z.string(), field: z.string(), label: z.string(), text: z.string(), lines: counts,
    range: z.strictObject({ lineStart: z.number(), lineEnd: z.number(), startsMidLine: z.boolean().optional(), endsMidLine: z.boolean().optional() }),
    source: z.strictObject({ repository: z.string(), path: z.string() }).optional(),
    evidenceBase: z.strictObject({ target: z.record(z.string(), z.json()), source: z.record(z.string(), z.json()).optional(), path: z.string(), digest: z.string(), commit: z.string().optional() }).optional(),
    evidenceUnavailable: z.strictObject({ code: z.literal('EVIDENCE_UNRESOLVED'), fixHint: z.string() }).optional(),
  })),
});
