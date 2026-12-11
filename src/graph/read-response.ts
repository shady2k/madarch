import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { canonicalJsonDigest } from '../model/canonical.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';

export const READ_BYTES = 8_192;
export const READ_NOTE_BYTES = 1024;

type ReadCode = 'INVALID_ARGUMENT' | 'UNKNOWN_KIND' | 'AMBIGUOUS_TARGET' | 'TARGET_UNAVAILABLE'
  | 'CURSOR_INVALID' | 'CURSOR_STALE' | 'SOURCE_UNAVAILABLE' | 'TEXT_CONFLICT' | 'RANGE_INVALID' | 'ITEM_TOO_LARGE' | 'TURN_CUT';

export function readError(code: ReadCode, message: string, fixHint: string, path?: string) {
  return { code, message, fixHint, ...(path === undefined ? {} : { path }), retryable: false };
}

export type ReadError = ReturnType<typeof readError>;

export class ReadRefusal extends Error {
  constructor(readonly detail: ReadError) {
    super(detail.message);
  }
}

export function readFailure(error: ReadError, meta?: ReadMeta): UnitToolAnswer {
  return { answer: { error, ...(meta === undefined ? {} : { _meta: meta }) }, isError: true };
}

interface IgnoredArgument {
  readonly path: string;
  readonly value: string;
  readonly suggestions: readonly string[];
}
interface ReadMeta {
  readonly catalogueRevision: string;
  readonly truncated: boolean;
  readonly nextCursor?: string;
  readonly ignored_arguments?: readonly IgnoredArgument[];
  readonly omissions?: readonly { section: string; code: string; count?: number }[];
}

interface Position {
  readonly offset: number;
  readonly column?: number;
  readonly section?: number;
  readonly item?: number;
  readonly link?: { readonly kind: string; readonly uid: string };
}

interface ReadCursor extends Position {
  readonly selection: string;
  readonly revision: string;
  readonly at: string;
}

const invalidCursor = () => new ReadRefusal(readError('CURSOR_INVALID',
  'This cursor does not belong to these arguments or this session.', 'Send the original arguments and the latest cursor, or restart without it.', '/cursor'));

export class ReadPage {
  readonly position: Position;
  readonly at: string;
  private readonly selection: string;

  constructor(
    private readonly secret: Uint8Array,
    private readonly catalogueRevision: string,
    private readonly revision: string,
    at: string,
    context: unknown,
    argumentsWithoutCursor: unknown,
    cursor: string | undefined,
    private readonly noteReserve: number,
  ) {
    this.selection = canonicalJsonDigest(JSON.parse(JSON.stringify([context, argumentsWithoutCursor])));
    if (cursor === undefined) {
      this.position = { offset: 0 };
      this.at = at;
      return;
    }
    const [body, encoded, extra] = cursor.split('.');
    if (body === undefined || encoded === undefined || extra !== undefined) throw invalidCursor();
    const signature = Buffer.from(encoded, 'base64url');
    const expected = this.signature(body);
    if (encoded !== signature.toString('base64url') || signature.length !== expected.length ||
      !timingSafeEqual(signature, expected)) throw invalidCursor();
    const held = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ReadCursor;
    if (held.selection !== this.selection) throw invalidCursor();
    if (held.revision !== this.revision) throw new ReadRefusal(readError('CURSOR_STALE',
      'The catalogue or graph changed after the previous page.', 'Restart the read without a cursor.', '/cursor'));
    const { selection: _selection, revision: _revision, at: _at, ...position } = held;
    this.position = position;
    this.at = held.at;
  }

  private signature(body: string) {
    return createHmac('sha256', this.secret).update(body).digest();
  }

  failure(error: ReadError, omissions?: ReadMeta['omissions']): UnitToolAnswer {
    return readFailure(error, {
      catalogueRevision: this.catalogueRevision, truncated: false,
      ...(omissions === undefined ? {} : { omissions }),
    });
  }

  success(data: unknown, next?: Position, extra?: Pick<ReadMeta, 'ignored_arguments' | 'omissions'>): UnitToolAnswer {
    const meta: ReadMeta = { catalogueRevision: this.catalogueRevision, truncated: next !== undefined, ...extra };
    if (next === undefined) return { answer: { data, _meta: meta }, isError: false };
    const body = Buffer.from(JSON.stringify({ ...next, selection: this.selection, revision: this.revision, at: this.at })).toString('base64url');
    return { answer: { data, _meta: { ...meta, nextCursor: `${body}.${this.signature(body).toString('base64url')}` } }, isError: false };
  }

  fits(result: UnitToolAnswer): boolean {
    return Buffer.byteLength(JSON.stringify(result.answer)) + this.noteReserve <= READ_BYTES;
  }

  /** Take complete ordered items. A position can lie inside one kind or entity's sections. */
  items<T>(rows: readonly T[], data: (items: readonly T[]) => unknown, options: {
    readonly next?: boolean;
    readonly extra?: Pick<ReadMeta, 'ignored_arguments' | 'omissions'>;
    readonly group?: (row: T) => string | number;
    readonly limit?: number;
    readonly positionOf?: (row: T) => Position;
    readonly fixHint: string;
  }): UnitToolAnswer {
    let result: UnitToolAnswer | undefined;
    const groups = new Set<string | number>();
    for (const [index, row] of rows.entries()) {
      const group = options.group?.(row) ?? index;
      if (!groups.has(group) && groups.size === options.limit) break;
      groups.add(group);
      const next = index + 1 < rows.length || options.next
        ? options.positionOf?.(row) ?? { offset: this.position.offset + index + 1 }
        : undefined;
      const candidate = this.success(data(rows.slice(0, index + 1)), next, options.extra);
      if (!this.fits(candidate)) break;
      result = candidate;
    }
    if (result !== undefined) return result;
    if (rows.length === 0) {
      const empty = this.success(data([]), undefined, options.extra);
      if (this.fits(empty)) return empty;
    }
    return readFailure(readError('ITEM_TOO_LARGE', 'One item exceeds the response budget.', options.fixHint));
  }
}

export function readCursorSecret(): Uint8Array {
  return randomBytes(32);
}
