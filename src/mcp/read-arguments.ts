import { z } from 'zod';

import type { ReadRef } from '../graph/read-reference.js';

export const graphRef: z.ZodType<ReadRef> = z.lazy(() => z.union([
  z.strictObject({ uid: z.uuid().transform(uid => uid.toLowerCase()) }),
  z.strictObject({
    kind: z.string().min(1),
    key: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    keyEdges: z.record(z.string().min(1), graphRef).optional(),
  }),
]));
const cursor = z.string().min(1).max(2048).optional();
const kinds = (max: number) => z.array(z.string()).min(1).max(max).optional();
const positive = z.int().positive();

export const sharedReadRequests = {
  graph_overview: {
    schema: z.strictObject({ kinds: kinds(16), limit: positive.max(100).optional(), cursor }),
    description: 'Discover graph kinds and their active counts. Name up to 16 kinds for fields, keys, text selectors and relation declarations. Use nextCursor with the same arguments to continue.',
  },
  search_entities: {
    schema: z.strictObject({
      query: z.string().trim().refine(query => [...query].length >= 1 && [...query].length <= 256 && !query.includes('\0'), '1–256 Unicode code points of text').meta({ minLength: 1, maxLength: 256 }),
      kinds: kinds(32), limit: positive.max(50).optional(), cursor,
    }),
    description: 'Find entities by literal name, path, alias or graph text, for example {"query":"README"}. Check coverage before treating an empty result as absence. Use a hit’s UID in get_entities or read_text.',
  },
  get_entities: {
    schema: z.strictObject({
      targets: z.array(graphRef).min(1).max(20),
      include: z.array(z.enum(['fields', 'edges', 'backlinks', 'opinions', 'evidence'])).max(5)
        .refine(sections => new Set(sections).size === sections.length, 'unique sections').meta({ uniqueItems: true }).optional(),
      cursor,
    }),
    description: 'Read up to 20 entities by UID or complete kind/key/keyEdges. Defaults to fields and outgoing edges. Request opinions and evidence for disputed fields, or use read_text for a full text field.',
  },
  read_text: {
    schema: z.strictObject({ target: graphRef, field: z.string().min(1), lineStart: positive.optional(), lineEnd: positive.optional(), cursor }),
    description: 'Read a declared text field or the pinned source selector from graph_overview. Line bounds are inclusive and start at 1. Follow nextCursor with the same arguments. Cite only when an evidenceBase is returned.',
  },
};

export type SharedReadTool = keyof typeof sharedReadRequests;
export type SharedReadInput<T extends SharedReadTool> = z.output<(typeof sharedReadRequests)[T]['schema']>;
