import { z } from 'zod';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import type { sharedGraphRead } from '../graph/shared-reads.js';

const transportCodes = ['INVALID_ARGUMENT', 'OPERATION_UNAVAILABLE', 'ATTEMPT_ENDED', 'INVALID_TOKEN', 'INTERNAL'] as const;
export const operationErrorCode = z.enum([
  ...transportCodes, 'UNKNOWN_KIND', 'AMBIGUOUS_TARGET', 'TARGET_UNAVAILABLE', 'CURSOR_INVALID', 'CURSOR_STALE',
  'SOURCE_UNAVAILABLE', 'TEXT_CONFLICT', 'RANGE_INVALID', 'ITEM_TOO_LARGE', 'TURN_CUT', 'CATALOGUE_UNAVAILABLE',
]);
export const errorDetail = z.strictObject({
  code: operationErrorCode, message: z.string(), path: z.string().optional(), fixHint: z.string(), retryable: z.boolean(),
});
export const readMeta = z.strictObject({
  catalogueRevision: z.string(), truncated: z.boolean(), nextCursor: z.string().optional(),
  ignored_arguments: z.array(z.strictObject({ path: z.string(), value: z.string(), suggestions: z.array(z.string()) })).optional(),
  omissions: z.array(z.strictObject({ section: z.string(), code: z.string(), count: z.number().optional() })).optional(),
});
export const operationError = z.strictObject({ error: errorDetail, _meta: readMeta.optional(), note: z.string().optional() });

export type WireType = 'string' | 'strings' | 'integer' | 'boolean';
export interface CliValue {
  readonly name: string;
  readonly help: string;
  readonly type: WireType;
  readonly path?: readonly (string | number)[];
}
export interface CliArgument extends CliValue {
  readonly required?: boolean;
}
type Permission = 'read' | 'discover';

export interface OperationContext {
  readonly audience: 'published' | 'attempt';
  readonly permissions: readonly Permission[];
  readonly graphReadRefusal?: () => { message: string; retryable: boolean } | undefined;
  readonly read: () => Promise<ReturnType<typeof sharedGraphRead>['validated']>;
  readonly invoke?: (tool: string, input: unknown, call: () => Promise<UnitToolAnswer>) => Promise<UnitToolAnswer>;
}

interface Surface {
  readonly id: string;
  readonly command: readonly string[];
  readonly argument?: CliArgument;
  readonly options?: readonly CliValue[];
  readonly stdin?: boolean;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly query?: Readonly<Record<string, WireType>>;
  readonly help: string;
  readonly example: string;
  readonly permission: Permission;
  readonly audiences: readonly OperationContext['audience'][];
  readonly output: z.ZodType;
  readonly errors: readonly z.output<typeof operationErrorCode>[];
  readonly error: typeof operationError;
}

export interface Operation extends Surface {
  readonly input: z.ZodType;
  allowed(context: OperationContext): boolean;
  dispatch(context: OperationContext, input: unknown): Promise<UnitToolAnswer>;
}

export function failure(code: z.output<typeof operationErrorCode>, message: string, path?: string, retryable = false, fixHint = 'See madarch describe for the operation contract.'): UnitToolAnswer {
  return { isError: true, answer: { error: { code, message, path, fixHint, retryable } } };
}

/**
 * The refusal one failed parse states: the first issue's own words, the JSON pointer of the field, and the keys the
 * failing object accepts when the issue is an unknown one. A client that reads only the message still learns which
 * field and which bound it broke, instead of guessing a smaller number call after call (ALX-3803).
 */
export function inputRefusal(surface: Surface, error: z.ZodError, hint: string): UnitToolAnswer {
  const issue = error.issues.find(one => one.code === 'unrecognized_keys') ?? error.issues[0]!;
  const parts: readonly (string | number | symbol)[] = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
  const path = parts.map(part => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
  const accepted = issue.code === 'unrecognized_keys' && issue.path.length === 0 && isObjectSchema(surface.input)
    ? ` Accepted keys: ${Object.keys(surface.input.shape).join(', ')}.` : '';
  return failure('INVALID_ARGUMENT', `${issue.message}${accepted}`, path.slice(0, 512), false, hint);
}

function isObjectSchema(schema: z.ZodType): schema is z.ZodObject {
  return schema instanceof z.ZodObject;
}

export function operation<T extends z.ZodType>(
  surface: Omit<Surface, 'error' | 'errors' | 'audiences'> & {
    input: T; tool?: string; errors?: readonly z.output<typeof operationErrorCode>[]; audiences?: Surface['audiences'];
    run(context: OperationContext, input: z.output<T>): Promise<UnitToolAnswer>;
  },
): Operation {
  const { run, tool, ...entry } = surface;
  const errors = [...transportCodes, ...surface.errors ?? []];
  const audiences = surface.audiences ?? ['published', 'attempt'];
  const allowed = (context: OperationContext) => audiences.includes(context.audience) && context.permissions.includes(surface.permission);
  return { ...entry, error: operationError, errors, audiences, allowed, async dispatch(context, input) {
    if (!allowed(context)) return failure('OPERATION_UNAVAILABLE', 'This operation is unavailable in this context.');
    const execute = async () => {
      const parsed = surface.input.safeParse(input);
      if (!parsed.success) return inputRefusal(surface, parsed.error, `Run madarch describe ${surface.id} --json for the accepted keys and bounds.`);
      return await run(context, parsed.data);
    };
    const result = await (tool === undefined || context.invoke === undefined ? execute() : context.invoke(tool, input, execute));
    const answer = JSON.parse(JSON.stringify(result.note === undefined ? result.answer : { ...Object(result.answer), note: result.note }));
    const checked = (result.isError ? operationError : surface.output).safeParse(answer);
    if (!checked.success || (result.isError && !errors.includes((answer as z.output<typeof operationError>).error.code))) {
      throw new Error(`The response for ${surface.id} violates its operation contract: ${checked.error?.message ?? 'undeclared error code'}`);
    }
    return { isError: result.isError, answer: checked.data };
  } };
}
