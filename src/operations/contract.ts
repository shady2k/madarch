import { z } from 'zod';
import type { PluginOperationScope } from './plugin-stdio.js';
import type { PluginLocalOperations } from './plugin.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import type { sharedGraphRead } from '../graph/shared-reads.js';

import type { KnowledgeProduct } from '../knowledge/product.js';

export const operationMethods = ['GET', 'POST', 'PATCH', 'DELETE'] as const;

const transportCodes = ['INVALID_ARGUMENT', 'OPERATION_UNAVAILABLE', 'ATTEMPT_ENDED', 'INVALID_TOKEN', 'INTERNAL', 'FORBIDDEN', 'UNSUPPORTED_MEDIA_TYPE'] as const;
export const operationErrorCode = z.enum([
  ...transportCodes, 'UNKNOWN_KIND', 'AMBIGUOUS_TARGET', 'TARGET_UNAVAILABLE', 'CURSOR_INVALID', 'CURSOR_STALE',
  'SOURCE_UNAVAILABLE', 'TEXT_CONFLICT', 'RANGE_INVALID', 'ITEM_TOO_LARGE', 'TURN_CUT', 'CATALOGUE_UNAVAILABLE', 'REVISION_CONFLICT', 'CONFLICT', 'WORK_REFUSED', 'RESERVATION_REFUSED', 'FACTS_REFUSED', 'REQUIRED_PARENT', 'PARENT_DELETE_RESTRICTED', 'PLUGIN_NEEDS_APPROVAL', 'MISSING_ENDPOINT',
]);
export const errorDetail = z.strictObject({
  code: operationErrorCode, message: z.string(), path: z.string().optional(), fixHint: z.string(), retryable: z.boolean(),
  conflict: z.strictObject({ field: z.string(), current: z.json().optional(), author: z.string() }).optional(),
});
export const readMeta = z.strictObject({
  catalogueRevision: z.string(), truncated: z.boolean(), nextCursor: z.string().optional(),
  ignored_arguments: z.array(z.strictObject({ path: z.string(), value: z.string(), suggestions: z.array(z.string()) })).optional(),
  omissions: z.array(z.strictObject({ section: z.string(), code: z.string(), count: z.number().optional() })).optional(),
});
export const operationError = z.strictObject({ error: errorDetail, _meta: readMeta.optional(), note: z.string().optional() });

export type WireType = 'string' | 'strings' | 'integer' | 'boolean' | 'assignments';
export interface CliValue {
  readonly name: string;
  readonly help: string;
  readonly type: WireType;
  readonly path?: readonly (string | number)[];
  readonly repeat?: boolean;
  readonly repeatJson?: boolean;
}
export interface CliArgument extends CliValue {
  readonly required?: boolean;
}
export const operationPermission = z.enum(['read', 'discover', 'author', 'work', 'plugin-read', 'plugin-write', 'local']);
type Permission = z.infer<typeof operationPermission>;
type Audience = 'published' | 'attempt' | 'plugin' | 'local';

export interface OperationContext {
  readonly audience: Audience;
  readonly product?: KnowledgeProduct;
  readonly permissions: readonly Permission[];
  readonly graphReadRefusal?: () => { message: string; retryable: boolean } | undefined;
  readonly read?: () => Promise<ReturnType<typeof sharedGraphRead>['validated']>;
  readonly invoke?: (tool: string, input: unknown, call: () => Promise<UnitToolAnswer>) => Promise<UnitToolAnswer>;
  readonly plugin?: PluginOperationScope;
  readonly localPlugin?: PluginLocalOperations;
}

export interface HttpProjection {
  readonly method: typeof operationMethods[number];
  readonly revision?: boolean;
  readonly successStatus?: 201;
  readonly path: string;
  readonly query?: Readonly<Record<string, WireType>>;
}

interface CliProjection {
  readonly command: readonly string[];
  readonly argument?: CliArgument;
  readonly trailingArgument?: CliArgument;
  readonly stdinText?: string;
  readonly fileArgument?: string;
  readonly options?: readonly CliValue[];
  readonly stdin?: boolean;
}

interface Surface {
  readonly tool?: string;
  readonly id: string;
  readonly cli?: CliProjection;
  readonly http?: HttpProjection;
  readonly stdio?: { readonly recordsOutput?: true };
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

export function failure(code: z.output<typeof operationErrorCode>, message: string, path?: string, retryable = false): UnitToolAnswer {
  return { isError: true, answer: { error: { code, message, path, fixHint: 'See madarch describe for the operation contract.', retryable } } };
}

export function operation<T extends z.ZodType, O extends z.ZodType, const I extends string>(
  surface: Omit<Surface, 'error' | 'errors' | 'audiences' | 'id' | 'output'> & {
    id: I;
    output: O;
    input: T;
    tool?: string;
    authorize?: (context: OperationContext) => boolean;
    outputFor?: (input: z.output<T>) => z.ZodType;
    errors?: readonly z.output<typeof operationErrorCode>[];
    audiences?: Surface['audiences'];
    run(context: OperationContext, input: z.output<T>): Promise<UnitToolAnswer>;
  },
): Operation & { readonly id: I; readonly input: T; readonly output: O } {
  const { run, tool, authorize, outputFor, ...entry } = surface;
  const errors = [...transportCodes, ...surface.errors ?? []];
  const audiences = surface.audiences ?? ['published', 'attempt'];
  const allowed = (context: OperationContext) => audiences.includes(context.audience)
    && (context.audience === 'plugin' ? surface.stdio !== undefined && context.plugin?.active() === true
      : context.audience === 'local' ? surface.cli !== undefined : surface.http !== undefined)
    && context.permissions.includes(surface.permission) && (authorize?.(context) ?? true);
  return { ...entry, ...(tool === undefined ? {} : { tool }), error: operationError, errors, audiences, allowed, async dispatch(context, input) {
    if (context.audience === 'plugin' && surface.stdio !== undefined && context.plugin?.active() !== true) {
      return failure('ATTEMPT_ENDED', 'The plugin unit has ended.');
    }
    if (!allowed(context)) return failure('OPERATION_UNAVAILABLE', 'This operation is unavailable in this context.');
    let output: z.ZodType = surface.output;
    const execute = async () => {
      const parsed = surface.input.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const parts = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
        const path = parts.map(part => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
        return failure('INVALID_ARGUMENT', 'The request does not match the operation input schema.', path.slice(0, 512));
      }
      output = outputFor?.(parsed.data) ?? output;
      return await run(context, parsed.data);
    };
    const result = await (tool === undefined || context.invoke === undefined ? execute() : context.invoke(tool, input, execute));
    const answer = JSON.parse(JSON.stringify(result.note === undefined ? result.answer : { ...Object(result.answer), note: result.note }));
    const checked = (result.isError ? operationError : output).safeParse(answer);
    if (!checked.success || (result.isError && !errors.includes((answer as z.output<typeof operationError>).error.code))) {
      throw new Error(`The response for ${surface.id} violates its operation contract: ${checked.error?.message ?? 'undeclared error code'}`);
    }
    return { isError: result.isError, answer: checked.data };
  } };
}
