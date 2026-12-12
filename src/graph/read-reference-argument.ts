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
const words = (min: number, max: number) => z.string().trim()
  .refine(value => [...value].length >= min && [...value].length <= max && !value.includes('\0'),
    `${min}–${max} Unicode code points of text`)
  .meta({ minLength: min, maxLength: max });
const literal = words(1, 256);

/** A phrase, or a filter beside an empty one: listing needs no guessed word (ALX-3803). */
export const hasSearchPhraseOrFilter = (args: {
  readonly query?: string; readonly mode?: 'all' | 'paths'; readonly pathSuffix?: string; readonly kinds?: readonly string[];
  readonly declaredOnly?: boolean; readonly includeCatalogue?: boolean;
}) =>
  (args.query ?? '') !== '' || args.mode === 'paths' || args.pathSuffix !== undefined || args.kinds !== undefined ||
  args.declaredOnly === true || args.includeCatalogue === true;

export const sharedReadRequests = {
  graph_overview: {
    schema: z.strictObject({ kinds: kinds(16), includeEmpty: z.boolean().optional(), limit: positive.max(100).optional(), cursor }),
    description: 'List populated kinds and counts. Set includeEmpty for the full catalogue, or pass kinds for schema details. Continue with nextCursor.',
  },
  search_entities: {
    schema: z.strictObject({
      query: words(0, 256).optional(),
      mode: z.enum(['all', 'paths']).optional(),
      pathSuffix: literal.optional(),
      kinds: kinds(32), limit: positive.max(50).optional(), cursor, declaredOnly: z.boolean().optional(),
      includeCatalogue: z.boolean().optional(), lang: z.string().min(1).max(32).optional(),
    }).refine(hasSearchPhraseOrFilter, {
      path: ['query'], message: 'Supply a search phrase, or a filter (mode paths, pathSuffix, kinds, declaredOnly, includeCatalogue) to list without one.',
    }).refine(args => args.pathSuffix === undefined || args.mode === 'paths', {
      path: ['pathSuffix'], message: 'pathSuffix requires paths mode.',
    }),
    description: 'Search names, paths, aliases and text. Leave the phrase empty with a filter to list: mode paths lists file paths (optionally only those with pathSuffix, e.g. ".md"), and kinds lists the entities of those kinds. Check coverage.',
  },
  get_entities: {
    schema: z.strictObject({
      targets: z.array(graphRef).min(1).max(20),
      include: z.array(z.enum(['fields', 'edges', 'backlinks', 'opinions', 'evidence'])).max(5)
        .refine(sections => new Set(sections).size === sections.length, 'unique sections').meta({ uniqueItems: true }).optional(),
      cursor,
    }),
    description: 'Read up to 20 entities by UID or complete kind/key/keyEdges. Defaults to fields and outgoing edges. Request opinions and evidence for disputed fields, or use madarch graph text for a full text field.',
  },
  read_text: {
    schema: z.strictObject({ target: graphRef, field: z.string().min(1).optional(), lineStart: positive.optional(), lineEnd: positive.optional(), cursor }),
    description: 'Read a text field. If omitted, prefer the pinned source, then the first populated text field in code-point order. Line bounds are inclusive and start at 1. A lineEnd past EOF is clipped to the last line. Follow nextCursor with the same arguments. Cite only when an evidenceBase is returned.',
  },
};

export type SharedReadTool = keyof typeof sharedReadRequests;
export type SharedReadInput<T extends SharedReadTool> = z.output<(typeof sharedReadRequests)[T]['schema']>;
