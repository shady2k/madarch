import { z } from 'zod';
import type { attemptReadContext } from '../fill/attempt-read-context.js';
import { PathReadRefusal } from '../fill/attempt-paths.js';
import { SnapshotError } from '../plugin/repository-snapshot.js';
import { failure, operation } from './contract.js';

const text = z.string();
const path = text.min(1).max(4_096);
const line = z.int().positive();
const oneLine = (value: string) => !value.includes('\r') && !value.includes('\n') && !value.includes('\0');
const file = z.strictObject({
  path, first: line, last: line,
  evidenceBase: z.strictObject({
    target: z.record(z.string(), z.json()), source: z.record(z.string(), z.json()).optional(), path, commit: text.optional(), digest: text,
  }).optional(),
});
const result = z.strictObject({
  data: z.strictObject({ text, files: z.array(file).optional() }),
  diagnostic: text.optional(),
});
const errors = ['SOURCE_UNAVAILABLE', 'UNKNOWN_KIND', 'CATALOGUE_UNAVAILABLE', 'TURN_CUT'] as const;
type Reads = ReturnType<typeof attemptReadContext>;
type Answer = Awaited<ReturnType<Reads['cat' | 'grep' | 'ls' | 'show']>>;

function read<const I extends string, T extends z.ZodType>(
  name: I, spec: Pick<Parameters<typeof operation>[0], 'argument' | 'trailingArgument' | 'options' | 'help' | 'example' | 'query'> & {
    input: T; method: 'GET' | 'POST';
  },
  run: (reads: Reads, input: z.output<T>) => Promise<Answer>,
) {
  const hint = `Run madarch ${name} --help.`;
  return operation({
    ...spec, id: `attempt.${name}`, command: [name], path: `/api/attempt/source/${name}`,
    audiences: ['attempt'], permission: 'read', textOutput: true, tool: name, output: result, errors,
    async run(context, input) {
      if (context.attemptReads === undefined) return failure('SOURCE_UNAVAILABLE', 'Attempt reads are unavailable.', undefined, false, hint);
      try {
        const found = await run(context.attemptReads, input);
        if (found === null) return failure('UNKNOWN_KIND', 'This kind is not declared in the catalogue.', '/kind', false, hint);
        if (found === undefined) return failure('CATALOGUE_UNAVAILABLE', 'The published catalogue is unavailable.', undefined, true, hint);
        const { diagnostic, ...data } = found;
        return { isError: false, answer: { data, diagnostic } };
      } catch (error) {
        if (error instanceof PathReadRefusal) return failure(error.invalid ? 'INVALID_ARGUMENT' : 'SOURCE_UNAVAILABLE', error.message, error.field, false, hint);
        if (error instanceof SnapshotError) return failure('SOURCE_UNAVAILABLE', 'The pinned repository could not supply the source.', undefined, false, hint);
        throw error;
      }
    },
  });
}

const pathArgument = { name: 'path', type: 'string', help: 'File or directory from ls; repositories prefix paths when more than one is granted' } as const;

export const attemptReadOperations = [
  read('ls', {
    method: 'GET', input: z.strictObject({ path: path.optional(), type: text.min(1).max(64).refine(value => value !== '.' && [...value.toLowerCase()].every(point =>
      'abcdefghijklmnopqrstuvwxyz0123456789_.+-'.includes(point)), 'Use a file extension such as ts or .md.').optional() }),
    query: { path: 'string', type: 'string' }, argument: pathArgument,
    options: [{ name: 'type', type: 'string', help: 'Filter by file extension, for example ts or .md' }],
    help: 'List pinned source paths. Open a directory to expand its immediate entries.',
    example: 'madarch ls src --type ts',
  }, (reads, input) => reads.ls(input.path, input.type)),
  read('cat', {
    method: 'POST', input: z.strictObject({ paths: z.array(path).min(1).max(20) }),
    argument: { name: 'paths', type: 'strings', variadic: true, required: true, help: 'Up to 20 paths, optionally with inclusive one-based ranges' },
    help: 'Read pinned files by path, with numbered lines. Use the line range on stderr to continue.',
    example: 'madarch cat README.md:1-40 src/index.ts',
  }, (reads, input) => reads.cat(input.paths)),
  read('grep', {
    method: 'GET', input: z.strictObject({ text: text.min(1).max(512).refine(oneLine, 'Use one line without NUL characters.'), path: path.optional(), from: path.optional() }),
    query: { text: 'string', path: 'string', from: 'string' },
    argument: { name: 'text', type: 'string', required: true, help: 'Literal, case-sensitive search text' }, trailingArgument: pathArgument,
    options: [{ name: 'from', type: 'string', help: 'Continue at a source coordinate from stderr (path:line)' }],
    help: 'Search pinned files for literal text. Show matching lines with one line of surrounding context.',
    example: 'madarch grep "order status" src',
  }, (reads, input) => reads.grep(input.text, input.path, input.from)),
  read('show', {
    method: 'GET', input: z.strictObject({ kind: text.min(1).max(256).refine(oneLine, 'Use one line without NUL characters.') }), query: { kind: 'string' },
    argument: { name: 'kind', type: 'string', required: true, help: 'Declared kind name' },
    help: 'Show a compact view of a declared kind and its visible entries.',
    example: 'madarch show code.file',
  }, (reads, input) => reads.show(input.kind)),
] as const;
