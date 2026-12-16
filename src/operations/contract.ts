import { allowsOperation, type DelegatedPrincipal, type DelegatedScope } from '../delegated-access.js';
import type { DelegatedAccess } from '../adapters/delegated-access.js';
import { z } from 'zod';
import type { PluginOperationScope } from './plugin-stdio.js';
import type { PluginLocalOperations } from './plugin.js';
import { type UnitToolAnswer } from '../fill/commands/types.js';
import type { sharedGraphRead } from '../graph/shared-reads.js';
import { operationPath } from './http-values.js';
import type { KnowledgeProduct } from '../knowledge/product.js';
import type { InstallationOwnerName } from '../local-sign-in.js';

export const operationMethods = ['GET', 'POST', 'PATCH', 'DELETE'] as const;
export const operationPermissions = ['read', 'discover', 'author', 'work', 'fill', 'submit', 'plugin-read', 'plugin-write', 'local', 'access'] as const;

const transportCodes = ['INVALID_ARGUMENT', 'OPERATION_UNAVAILABLE', 'ATTEMPT_ENDED', 'INVALID_TOKEN', 'INTERNAL', 'FORBIDDEN', 'UNSUPPORTED_MEDIA_TYPE'] as const;
export const operationErrorCode = z.enum([
  ...transportCodes, 'UNKNOWN_KIND', 'AMBIGUOUS_TARGET', 'TARGET_UNAVAILABLE', 'CURSOR_INVALID', 'CURSOR_STALE',
  'FILL_CONFLICT', 'FILL_PLAN_CHANGED', 'FILL_AGENT_REQUIRED', 'ATTEMPT_MISMATCH', 'CROSS_SITE', 'UNIT_FINALIZED', 'NOT_COMMITTED', 'EVIDENCE_INVALID', 'NOT_AUTHORIZED',
  'SOURCE_UNAVAILABLE', 'TEXT_CONFLICT', 'RANGE_INVALID', 'ITEM_TOO_LARGE', 'TURN_CUT', 'CATALOGUE_UNAVAILABLE',
  'REVISION_CONFLICT', 'CONFLICT', 'WORK_REFUSED', 'RESERVATION_REFUSED', 'FACTS_REFUSED', 'REQUIRED_PARENT', 'PARENT_DELETE_RESTRICTED', 'PLUGIN_NEEDS_APPROVAL', 'MISSING_ENDPOINT', 'PAIRING_EXPIRED', 'RATE_LIMITED',
]);
export const batchItem = z.strictObject({
  index: z.int().nonnegative(), key: z.json().optional(),
  status: z.enum(['accepted', 'duplicate', 'held', 'rejected']),
  uid: z.string().optional(), code: z.string().optional(), reason: z.string().optional(),
  fixHint: z.string().optional(), path: z.string().optional(),
});
export const errorDetail = z.strictObject({
  code: operationErrorCode, message: z.string(), path: z.string().optional(), fixHint: z.string(), retryable: z.boolean(), items: z.array(batchItem).optional(),
  conflict: z.strictObject({ field: z.string(), current: z.json().optional(), author: z.string() }).optional(),
});
export const readMeta = z.strictObject({
  catalogueRevision: z.string(), truncated: z.boolean(), nextCursor: z.string().optional(),
  ignored_arguments: z.array(z.strictObject({ path: z.string(), value: z.string(), suggestions: z.array(z.string()) })).optional(),
  omissions: z.array(z.strictObject({ section: z.string(), code: z.string(), count: z.number().optional() })).optional(),
});
export const operationError = z.strictObject({ error: errorDetail, _meta: readMeta.optional() });

/**
 * The header a response carries the note `UnitToolAnswer.note` states, percent-encoded, beside a body that stays the
 * operation's own answer: a signal about the fill's limit is not part of the data a client parses, so it never reaches
 * the JSON a client reads from standard output (owner's decision, 2026-12-12, ALX-3869).
 */
export const operationNoteHeader = 'x-madarch-note';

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
  readonly variadic?: boolean;
}
type Permission = typeof operationPermissions[number];

interface Invocation {
  readonly params: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

export interface OperationContext {
  readonly audience: 'published' | 'attempt' | 'plugin' | 'local';
  readonly permissions: readonly Permission[];
  readonly product?: KnowledgeProduct;
  readonly delegated?: DelegatedPrincipal;
  readonly withOwnerName?: <T>(use: (name: InstallationOwnerName) => Promise<T>) => Promise<T>;
  readonly access?: { readonly owner: string; readonly product: string; readonly store: DelegatedAccess };
  readonly attempt?: { readonly run: string; readonly unit: string; readonly commands?: ReturnType<typeof import('../fill/commands/dispatch.js').fillCommands>; readonly submit?: (input: unknown) => Promise<UnitToolAnswer> };
  readonly attemptReads?: ReturnType<typeof import('../fill/attempt-read-context.js').attemptReadContext>;
  readonly fill?: import('./fill.js').FillOperations;
  readonly graphReadRefusal?: () => { message: string; retryable: boolean } | undefined;
  readonly plugin?: PluginOperationScope;
  readonly localPlugin?: PluginLocalOperations;
  readonly read?: () => Promise<ReturnType<typeof sharedGraphRead>['validated']>;
  readonly invoke?: (tool: string, input: unknown, call: () => Promise<UnitToolAnswer>) => Promise<UnitToolAnswer>;
}

interface Surface {
  readonly id: string;
  readonly command?: readonly string[];
  readonly textOutput?: true;
  readonly argument?: CliArgument;
  readonly trailingArgument?: CliArgument;
  readonly options?: readonly CliValue[];
  readonly stdin?: boolean;
  readonly rawStdin?: true;
  readonly stdinText?: string;
  readonly fileArgument?: string;
  readonly revision?: boolean;
  readonly successStatus?: 201 | 202;
  readonly method?: typeof operationMethods[number];
  readonly path?: string;
  readonly stdio?: { readonly recordsOutput?: true };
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
  readonly tool?: string;
  readonly delegation?: { readonly action: DelegatedScope['action']; readonly scope: 'all' | 'kind' | 'none' };
  readonly input: z.ZodType;
  inputDescription(context?: OperationContext): Record<string, unknown>;
  allowed(context: OperationContext): boolean;
  dispatch(context: OperationContext, input: unknown, invocation?: Invocation): Promise<UnitToolAnswer>;
}

export function failure(code: z.output<typeof operationErrorCode>, message: string, path?: string, retryable = false, fixHint = 'See madarch describe for the operation contract.'): UnitToolAnswer {
  return { isError: true, answer: { error: { code, message, path, fixHint, retryable } } };
}

/**
 * The refusal one failed parse states: the first issue's own words, the JSON pointer of the field, and the keys the
 * failing object accepts when the issue is an unknown one. A client that reads only the message still learns which
 * field and which bound it broke, instead of guessing a smaller number call after call (ALX-3803).
 */
const authorshipKeys = ['author', 'initiator', 'issuer', 'client', 'delegatedBy', 'delegated_by'] as const;
export function suppliedAuthorship(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  return authorshipKeys.find(name => Object.hasOwn(value, name));
}

export const operationPathValue = z.string().refine(value =>
  value.isWellFormed() && value.trim() !== '' && value !== '.' && value !== '..' && [...value].every(char => {
    const code = char.codePointAt(0)!;
    return char !== '/' && char !== '\\' && code >= 32 && code !== 127;
  }), 'Supply a valid path parameter.');

// An attempt unit is an opaque identifier whose encoded route parameter can contain slashes.
export const attemptUnitPathValue = z.string().refine(value =>
  value.split('/').every(segment => operationPathValue.safeParse(segment).success), 'Supply a valid fill unit identity.');

export function issuePath(issue: z.core.$ZodIssue): string {
  const parts = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
  return parts.map(part => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('').slice(0, 512);
}

function inputRefusal(error: z.ZodError, hint: string): UnitToolAnswer {
  const issue = error.issues.find(one => one.code === 'unrecognized_keys') ?? error.issues[0]!;
  return failure('INVALID_ARGUMENT', issue.message, issuePath(issue), false, hint);
}

export function operation<T extends z.ZodType, O extends z.ZodType, const I extends string>(
  surface: Omit<Surface, 'error' | 'errors' | 'audiences' | 'id' | 'output'> & {
    id: I; output: O; authorize?: (context: OperationContext) => boolean; outputFor?: (input: z.output<T>) => z.ZodType;
    delegation?: { action: DelegatedScope['action']; kinds?: 'none' | ((input: z.output<T>) => readonly string[]) };
    input: T; documentedInput?: z.ZodType; tool?: string; unitTool?: import('../fill/commands/port.js').CommandName; errors?: readonly z.output<typeof operationErrorCode>[]; audiences?: Surface['audiences'];
    run(context: OperationContext, input: z.output<T>, invocation: Invocation): Promise<UnitToolAnswer>;
  },
): Operation & { readonly id: I; readonly input: T; readonly output: O } {
  const { run, tool, unitTool, authorize, outputFor, delegation, documentedInput, ...entry } = surface;
  const pathParameters: string[] = [];
  if (entry.path !== undefined) operationPath(entry.path, name => { pathParameters.push(name); return name; });
  const errors = [...transportCodes, ...(surface.method === 'POST' ? ['CROSS_SITE', 'UNSUPPORTED_MEDIA_TYPE'] as const : []), ...surface.errors ?? []];
  const audiences = surface.audiences ?? ['published', 'attempt'];
  const allowed = (context: OperationContext) => audiences.includes(context.audience) && context.permissions.includes(surface.permission)
    && (context.audience === 'plugin' ? surface.stdio !== undefined && context.plugin?.active() === true : context.audience === 'local' ? surface.command !== undefined : surface.method !== undefined && surface.path !== undefined)
    && (context.delegated === undefined || (delegation !== undefined && context.delegated.rights.actions.includes(delegation.action)
      && (delegation.kinds !== undefined || context.delegated.rights.kinds === null)))
    && (authorize?.(context) ?? true)
    && (unitTool === undefined || context.attempt?.commands?.get(unitTool) !== undefined);
  return { ...entry, ...(delegation === undefined ? {} : { delegation: { action: delegation.action, scope: typeof delegation.kinds === 'function' ? 'kind' as const : delegation.kinds ?? 'all' } }),
    ...(tool === undefined ? {} : { tool }), error: operationError, errors, audiences, allowed,
    inputDescription(context) {
      return (unitTool === undefined ? undefined : context?.attempt?.commands?.get(unitTool)?.definition.inputSchema)
        ?? z.toJSONSchema(documentedInput ?? surface.input, { io: 'input' });
    },
    async dispatch(context, input, invocation = { params: {} }) {
    if (context.audience === 'plugin' && surface.stdio !== undefined && context.plugin?.active() !== true) return failure('ATTEMPT_ENDED', 'The plugin unit has ended.');
    if (context.delegated !== undefined && !allowed(context)) return failure('FORBIDDEN', 'The delegated grant does not allow this operation.');
    if (surface.permission === 'access' && context.access === undefined) return failure('FORBIDDEN', 'Sign in as a person to manage access.');
    if (!allowed(context)) return failure('OPERATION_UNAVAILABLE', 'This operation is unavailable in this context.');
    const bound = unitTool === undefined ? undefined : context.attempt!.commands!.get(unitTool)!;
    if (bound !== undefined) {
      for (const key of ['run', 'unit'] as const) {
        if (invocation.params[key] !== context.attempt![key]) {
          return failure('ATTEMPT_MISMATCH', 'The address does not name this fill attempt.', '/' + key);
        }
      }
    }
    let output: z.ZodType = surface.output;
    const execute = async () => {
      if (surface.method === 'POST') {
        const missing = pathParameters.find(name => !invocation.params[name]?.trim());
        if (missing !== undefined) return failure('INVALID_ARGUMENT', 'The request must name a path parameter.', '/' + missing);
      }
      const request = bound?.request ?? surface.input;
      const parsed = request.safeParse(input, {
        error(issue) {
          // Zod exposes the schema that raised this issue here, before it finalizes the error.
          if (issue.code !== 'unrecognized_keys' || !(issue.inst instanceof z.ZodObject)) return undefined;
          const config = z.config();
          const fallback = config.customError?.(issue) ?? config.localeError?.(issue);
          const message = typeof fallback === 'string' ? fallback : fallback?.message ?? 'Unrecognized keys.';
          const keys = Object.keys(issue.inst.shape).join(', ');
          return `${message} Accepted keys: ${keys || 'none'}.`;
        },
      });
      if (!parsed.success) {
        const help = context.audience === 'attempt' && surface.command !== undefined
          ? `madarch ${surface.command.join(' ')} --help`
          : `madarch describe ${surface.id} --json`;
        return inputRefusal(parsed.error, `Run ${help} for the accepted keys and bounds.`);
      }
      if (context.delegated !== undefined && delegation !== undefined && !allowsOperation(context.delegated.rights, {
        action: delegation.action, kinds: typeof delegation.kinds === 'function' ? delegation.kinds(parsed.data as z.output<T>) : delegation.kinds ?? 'all',
      })) return failure('FORBIDDEN', 'The delegated grant does not cover the operation’s kinds.');
      output = outputFor?.(parsed.data as z.output<T>) ?? output;
      return await run(context, parsed.data as z.output<T>, invocation);
    };
    const result = await (tool === undefined || context.invoke === undefined ? execute() : context.invoke(tool, input, execute));
    const answer = JSON.parse(JSON.stringify(result.answer));
    const checked = (result.isError ? operationError : output).safeParse(answer);
    if (!checked.success || (result.isError && !errors.includes((answer as z.output<typeof operationError>).error.code))) {
      throw new Error(`The response for ${surface.id} violates its operation contract: ${checked.error?.message ?? 'undeclared error code'}`);
    }
    return { isError: result.isError, answer: checked.data, ...(result.note === undefined ? {} : { note: result.note }) };
  } };
}
