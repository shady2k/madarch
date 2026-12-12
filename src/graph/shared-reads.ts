import { randomUUID } from 'node:crypto';
import { sharedReadSnapshot, type GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { ReadContext } from '../graph/graphql-read.js';
import { boundFileText, type FileTextResult } from '../knowledge/file-text-shape.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import { sharedReadRequests, type SharedReadInput, type SharedReadTool } from './read-reference-argument.js';
import { ReadPage, ReadRefusal, READ_BYTES, READ_NOTE_BYTES, readCursorSecret, readError, readFailure, type ReadRevision } from './read-response.js';
import { entities, evidenceSupport, graphText, overview, search, sourceSelector, targetError, textFields, type EvidenceSupport } from './shared-read-data.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import type { PinnedTextBuildJob } from '../knowledge/pinned-text-build.js';
import type { PinnedTextReadAnswer } from '../knowledge/pinned-text-read.js';
import type { OuterTransaction } from '../history-types.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';

type PinnedRequest = Parameters<AgentSourceReads['readText']>[0] & { readonly commit?: string };

interface SharedGraphSource {
  readonly owner: GraphReadOwner;
  readonly folder: string;
  readonly scope?: unknown;
  readonly note?: boolean;
  readonly retainPathListings?: boolean;
  readonly publishedPins?: boolean;
  readonly pinnedCommit?: (repository: string) => string | undefined;
  readonly readPinned?: (ask: PinnedRequest) => ReturnType<AgentSourceReads['readText']>;
  readonly onPinnedRead?: (ask: PinnedRequest) => Promise<void>;
  /**
   * The pinned text index's read gate: a search resolves the sealed publication of exactly this read's pins, inside this
   * read's snapshot. A host that has no index wired omits it, and `search_entities` reports the source coverage as
   * unavailable rather than as an absence of matches.
   */
  readonly sourceText?: (ask: {
    readonly transaction: OuterTransaction;
    readonly manifest: KindsManifest;
    readonly needle: string;
    readonly limit: number;
    /** The caller's kind selection: the index holds the file kind's text and nothing else. */
    readonly kinds: readonly string[];
  }) => Promise<PinnedTextReadAnswer>;
  /**
   * The projection this snapshot resolves, as one string: a continuation is bound to it, so a cursor read against one
   * publication is never continued against another (ADR 0042, "Read gate": a coverage/publication change invalidates a
   * continuation with `CURSOR_STALE`).
   */
  readonly sourceTextStamp?: (transaction: OuterTransaction, manifest: KindsManifest) => Promise<string>;
  /** Asks for a revision this read could not resolve: the host enqueues the build after the snapshot, never inside it. */
  readonly onSourceTextMissing?: (build: PinnedTextBuildJob) => Promise<void>;
}

function parsed<T extends SharedReadTool>(tool: T, input: unknown): SharedReadInput<T> {
  const result = sharedReadRequests[tool].schema.safeParse(input === undefined ? {} : input);
  if (result.success) return result.data as SharedReadInput<T>;
  const issue = result.error.issues[0]!;
  const parts = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
  const path = parts.map(part => `/${String(part).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('').slice(0, 512);
  throw new ReadRefusal(readError('INVALID_ARGUMENT', 'The arguments do not match the tool schema.', 'Use madarch describe for the required fields and bounds.', path));
}

function normalized(args: Omit<SharedReadInput<SharedReadTool>, 'cursor'>, tool: SharedReadTool) {
  const selected = args as { include?: string[]; kinds?: string[]; limit?: number; lineStart?: number };
  const defaults = { graph_overview: 12, search_entities: 10, get_entities: undefined, read_text: undefined };
  return {
    ...args, limit: selected.limit ?? defaults[tool],
    ...(selected.kinds === undefined ? {} : { kinds: [...selected.kinds].sort(byCodePoint) }),
    ...(tool !== 'read_text' ? {} : { lineStart: selected.lineStart ?? 1 }),
    ...(tool !== 'get_entities' ? {} : { include: [...(selected.include ?? ['fields', 'edges'])].sort(byCodePoint) }),
  };
}

const tooLarge = () => readFailure(readError('ITEM_TOO_LARGE', 'One item exceeds the response budget.', 'Use a narrower selector or a UID.'));
const sourceUnavailable = () => readFailure(readError('SOURCE_UNAVAILABLE', 'The selected text is unavailable in this view.', 'Check the declared text selectors and use a visible pinned text source.'));
const rangeInvalid = (lines?: number) => readFailure(readError('RANGE_INVALID',
  lines === undefined ? 'The requested line range is reversed.' : `The text has ${lines} lines.`,
  lines === undefined ? 'Set lineEnd at or after lineStart.' : `Set lineStart within lines 1–${lines}.`, lines === undefined ? '/lineEnd' : '/lineStart'));

interface TextChunk {
  readonly text: string;
  readonly lines: number;
  readonly next: FileTextResult['next'];
}

function graphChunk(value: string, from: number, column: number, to: number, requestedEnd: number | undefined): TextChunk {
  const lines = value.split('\n');
  const selected = lines.slice(from - 1, to);
  if (selected[0] !== undefined) selected[0] = selected[0].slice(column - 1);
  // Keep separators in the bytes so successive pages can be joined without inventing a newline.
  const text = selected.join('\n') + (selected.length > 0 && to < Math.min(requestedEnd ?? lines.length, lines.length) ? '\n' : '');
  return { text, lines: lines.length, next: null };
}

function textPage(
  page: ReadPage, uid: string, kind: string, field: string, chunk: TextChunk, from: number, column: number, requestedEnd: number | undefined, to: number,
  label: string, support?: EvidenceSupport, pinnedSource?: Pick<PinnedRequest, 'repository' | 'path'>,
): UnitToolAnswer {
  const { lines } = chunk;
  if (from > lines) return rangeInvalid(lines);
  const data = (text: string, end: number, endsMidLine: boolean) => ({
    ref: { uid }, kind, field, label, text,
    range: { lineStart: from, lineEnd: end, ...(column === 1 ? {} : { startsMidLine: true }), ...(endsMidLine ? { endsMidLine: true } : {}) },
    lines,
    ...(pinnedSource === undefined ? {} : { source: { repository: pinnedSource.repository, path: pinnedSource.path } }),
    ...(support === undefined
      ? { evidenceUnavailable: {
          code: 'EVIDENCE_UNRESOLVED',
          fixHint: pinnedSource !== undefined
            ? 'This read resolved no admitted immutable content target for the file; cite evidence only from an admitted blob entity.'
            : 'Graph text is not immutable evidence; cite the field\'s own evidence through madarch graph show --include evidence.',
        } }
      : { evidenceBase: {
          target: support.target, path: support.path,
          ...(support.commit === undefined ? {} : { commit: support.commit }),
          digest: support.digest,
        } }),
  });
  const end = Math.min(to, lines);
  const following = chunk.next ?? (end < Math.min(requestedEnd ?? lines, lines) ? { line: end + 1, column: 1 } : null);
  function response(text: string, next: TextChunk['next']) {
    const last = next === null ? end : next.column === 1 ? next.line - 1 : next.line;
    return page.success(data(text, last, next !== null && next.column !== 1),
      next === null ? undefined : { offset: next.line, column: next.column });
  }
  const initial = response(chunk.text, following);
  if (page.fits(initial)) return initial;

  // Fit against escaped JSON, even when every character expands. The file
  // reader keeps whole lines when possible and otherwise supplies a column.
  let low = 1;
  let high = READ_BYTES;
  let fitting: UnitToolAnswer | undefined;
  while (low <= high) {
    const bytes = Math.floor((low + high) / 2);
    const cut = boundFileText(chunk.text, from, column, bytes);
    const result = response(cut.text, cut.next ?? following);
    if (page.fits(result)) {
      if (cut.text.length > 0) fitting = result;
      low = bytes + 1;
    } else {
      high = bytes - 1;
    }
  }
  return fitting ?? tooLarge();
}

async function prepareText(
  read: ReadContext, manifest: KindsManifest, args: SharedReadInput<'read_text'>, page: ReadPage, source: SharedGraphSource,
): Promise<UnitToolAnswer | (() => Promise<UnitToolAnswer>)> {
  const held = await read.taskEntity(args.target);
  if (held === undefined || typeof held === 'string') return readFailure(targetError(held, '/target'));
  const pinnedField = sourceSelector(manifest, held.kind);
  const field = args.field ?? pinnedField ?? textFields(await read.taskFields(held), manifest, held.kind)
    .filter(candidate => candidate.lines !== undefined).map(candidate => candidate.field).sort(byCodePoint)[0];
  if (field === undefined) return sourceUnavailable();
  const start = args.lineStart ?? 1;
  if (args.lineEnd !== undefined && args.lineEnd < start) return rangeInvalid();
  const from = page.position.offset || start;
  const column = page.position.column ?? 1;
  const to = Math.min(args.lineEnd ?? Number.MAX_SAFE_INTEGER, from + (column === 1 ? 199 : 0));
  const finish = (chunk: TextChunk, label: string, support?: EvidenceSupport, pinnedSource?: Pick<PinnedRequest, 'repository' | 'path'>) =>
    textPage(page, held.uid, held.kind, field, chunk, from, column, args.lineEnd, to, Array.from(label.slice(0, 480)).slice(0, 240).join(''), support, pinnedSource);
  if (field !== pinnedField) {
    const value = await graphText(read, held, field);
    if (value === undefined) return readFailure(readError('INVALID_ARGUMENT', 'The kind does not declare that text selector.', 'Use madarch graph schema to find declared text fields.', '/field'));
    if (value.contested) return readFailure(readError('TEXT_CONFLICT', 'The text has disputed opinions.', "Use madarch graph show --include opinions,evidence.", '/field'));
    return typeof value.selected?.value === 'string'
      ? finish(graphChunk(value.selected.value, from, column, to, args.lineEnd), await read.taskLabel(held))
      : sourceUnavailable();
  }
  const file = await read.taskFile(held, source.publishedPins === true);
  if (file === undefined || source.readPinned === undefined) return sourceUnavailable();
  const commit = source.pinnedCommit?.(file.repository);
  if (source.pinnedCommit !== undefined && commit === undefined) return sourceUnavailable();
  const pinned = commit === undefined ? file : { ...file, commit };
  // The citation is resolved in the read's own snapshot, before the pinned bytes are asked for.
  const support = await evidenceSupport(read, manifest, held, pinned);
  const ask = { ...pinned, moved: false, from, to, ...(column === 1 ? {} : { fromColumn: column }) };
  return async () => {
    const found = await source.readPinned!(ask);
    if (found === undefined || found.binary === true || found.blob !== pinned.blob || found.moved === true ||
      typeof found.text !== 'string' || typeof found.lines !== 'number') return sourceUnavailable();
    const result = finish({ text: found.text, lines: found.lines, next: (found.next ?? null) as TextChunk['next'] }, pinned.path, support, pinned);
    if (!result.isError) await source.onPinnedRead?.(ask);
    return result;
  };
}

/** Both registry profiles receive the same read port, with a cursor key scoped to the host session. */
export function sharedGraphRead(source: SharedGraphSource) {
  const secret = readCursorSecret();
  const manifests = new Map<string, KindsManifest>();
  // Each attempt holds at most four search windows. Their pages need no live read transaction.
  const pathListings = new Map<string, { revision: ReadRevision; render: (page: ReadPage) => UnitToolAnswer }>();
  const dispatch = async (tool: SharedReadTool, input: SharedReadInput<SharedReadTool>): Promise<UnitToolAnswer> => {
    try {
      const { cursor, ...args } = input;
      const askedSearch = args as SharedReadInput<'search_entities'>;
      const retainPaths = source.retainPathListings === true && tool === 'search_entities' && askedSearch.mode === 'paths';
      const scope = [tool, source.folder, source.scope];
      const selection = normalized(args, tool);
      const noteReserve = source.note ? READ_NOTE_BYTES : 0;
      if (retainPaths && cursor !== undefined) {
        let render: ((page: ReadPage) => UnitToolAnswer) | undefined;
        const page = new ReadPage(secret, revision => {
          const held = pathListings.get(revision);
          render = held?.render;
          return held?.revision;
        }, scope, selection, cursor, noteReserve);
        return render!(page);
      }
      const answer = await sharedReadSnapshot(source.owner, source.folder, manifests, async ({ catalogueRevision, revision, at, manifest, contract, countKinds, atTime, transaction }) => {
        // The continuation is bound to the text projection as well as to the graph: a page read against one publication
        // cannot be continued against another, and a projection that moved is `CURSOR_STALE`, never a shift. A search
        // whose kinds exclude the file kind has no source scope at all, so it neither reads nor binds the projection.
        const requestedKinds = (args as { kinds?: readonly string[] }).kinds;
        const file = tool === 'search_entities' ? resolveFileText(manifest) : undefined;
        const asksFileText = tool === 'search_entities' && askedSearch.mode !== 'paths' && (askedSearch.query ?? '') !== ''
          && file !== undefined && file.repositories.size > 0 && (requestedKinds === undefined || requestedKinds.includes(file.kind));
        const projection = asksFileText && source.sourceTextStamp !== undefined
          ? `|text:${await source.sourceTextStamp(transaction, manifest)}` : '';
        const binding = { catalogueRevision, revision: `${catalogueRevision}:${revision}${projection}${retainPaths ? ':' + randomUUID() : ''}`, at };
        const page = new ReadPage(secret, binding, scope, selection, cursor, noteReserve);
        if (tool === 'graph_overview') return await overview(manifest, contract, args as SharedReadInput<'graph_overview'>, page, countKinds);
        const read = atTime(page.at, tool === 'search_entities' ? (args as SharedReadInput<'search_entities'>).lang : undefined);
        if (tool === 'search_entities') {
          let build: PinnedTextBuildJob | undefined;
          const answer = await search(read, manifest, contract, args as SharedReadInput<'search_entities'>, page,
            source.sourceText === undefined || file?.repositories.size === 0 ? undefined : async ask => {
              const result = await source.sourceText!({ ...ask, manifest });
              build ??= result.build;
              return result;
            }, transaction, retainPaths ? render => {
              pathListings.set(binding.revision, { revision: binding, render });
              if (pathListings.size > 4) pathListings.delete(pathListings.keys().next().value!);
            } : undefined);
          const missing = build;
          if (missing === undefined || source.onSourceTextMissing === undefined) return answer;
          // The queue's job is its own write transaction: it is asked for only once this read's snapshot has closed.
          return async () => { await source.onSourceTextMissing!(missing).catch(() => undefined); return answer; };
        }
        if (tool === 'get_entities') return await entities(read, manifest, args as SharedReadInput<'get_entities'>, page);
        return await prepareText(read, manifest, args as SharedReadInput<'read_text'>, page, source);
      });
      return typeof answer === 'function' ? await answer() : answer ?? sourceUnavailable();
    } catch (error) {
      if (error instanceof ReadRefusal) return readFailure(error.detail);
      throw error;
    }
  };
  const validated = async (name: SharedReadTool, input: SharedReadInput<SharedReadTool>): Promise<UnitToolAnswer> => await withSpan(
    'graph.sharedRead', { 'graph.command': name }, async span => {
      const result = await dispatch(name, input);
      const response = result.answer as { error?: { code: string }; _meta?: { truncated?: boolean } };
      if (response.error !== undefined) span.setAttribute('graph.error.code', response.error.code);
      if (response._meta?.truncated === true) span.setAttribute('graph.read.truncated', true);
      return result;
    },
  );
  return Object.assign(async (name: string, input: unknown): Promise<UnitToolAnswer> => {
    if (!Object.hasOwn(sharedReadRequests, name)) throw new Error('Registry dispatched an unknown read.');
    const tool = name as SharedReadTool;
    try { return await validated(tool, parsed(tool, input)); }
    catch (error) {
      if (error instanceof ReadRefusal) return readFailure(error.detail);
      throw error;
    }
  }, { validated });
}
