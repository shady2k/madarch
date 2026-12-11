import { z } from 'zod';

const id = z.string().min(1).refine(value => value === value.trim(), 'an identifier cannot have surrounding whitespace');
// The graph read API exposes UTC milliseconds. Normalize before PostgreSQL can
// round the source's nanoseconds across a millisecond boundary.
const timestamp = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const nullableText = z.string().nullable().default(null);
const nullableTimestamp = timestamp.nullable().default(null);
const sourceEnums = { status: z.string(), priority: z.number().int(), issue_type: z.string() };
export const beadsMappedFields = Object.keys(sourceEnums);
const task = z.object({
  ...sourceEnums,
  id, title: z.string().refine(value => value.trim() !== '', 'a title is required'),
  description: nullableText,
  labels: z.array(z.string()).nullable().default(null),
  created_at: nullableTimestamp, updated_at: nullableTimestamp, created_by: nullableText,
  closed_at: nullableTimestamp, close_reason: nullableText, defer_until: nullableTimestamp,
  deleted_at: nullableTimestamp, delete_reason: nullableText,
});
const envelope = z.object({
  comments: z.unknown().optional(), dependencies: z.unknown().optional(),
});
const comment = z.object({
  id: z.union([id, z.number().int().nonnegative()]), issue_id: id.optional(),
  text: z.string(), author: z.string(), created_at: timestamp,
});
const dependency = z.object({ issue_id: id.optional(), depends_on_id: id, type: id });

type Entry<T> = { value: T; error?: never } | { value?: never; error: string };

function parse<T>(schema: z.ZodType<T>, input: unknown): Entry<T> {
  const result = schema.safeParse(input);
  if (result.success) return { value: result.data };
  return { error: result.error.issues.map(issue => `${issue.path.join('.') || 'record'}: ${issue.message}`).join(', ') };
}

export type BeadsTask = z.infer<typeof task>;
export interface BeadsLine {
  line: number;
  task: Entry<BeadsTask>;
  comments: Entry<z.infer<typeof comment>>[];
  dependencies: Entry<z.infer<typeof dependency>>[];
}

export function parseBeadsExport(bytes: Buffer): BeadsLine[] {
  const lines: BeadsLine[] = [];
  const collection = z.array(z.unknown());
  function entries<T>(schema: z.ZodType<T>, raw: unknown, name: string): Entry<T>[] {
    if (raw == null) return [];
    const parsed = parse(collection, raw);
    return parsed.value === undefined
      ? [{ error: `${name}: ${parsed.error}` }]
      : parsed.value.map(value => parse(schema, value));
  }
  // Decode each line separately so malformed bytes in one line leave later records importable.
  let start = 0;
  let line = 0;
  while (start < bytes.length) {
    const newline = bytes.indexOf(10, start);
    const end = newline === -1 ? bytes.length : newline;
    const raw = bytes.subarray(start, end);
    start = end + 1;
    line += 1;
    let input: unknown;
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: line !== 1 }).decode(raw);
      if (text.trim() === '') continue;
      input = JSON.parse(text);
    } catch {
      lines.push({ line, task: { error: 'invalid UTF-8 or JSON' }, comments: [], dependencies: [] });
      continue;
    }
    const collections = parse(envelope, input);
    lines.push({ line, task: parse(task, input),
      comments: entries(comment, collections.value?.comments, 'comments'),
      dependencies: entries(dependency, collections.value?.dependencies, 'dependencies'),
    });
  }
  return lines;
}
