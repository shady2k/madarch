/** The CPU read, fold, layout and HTML work lives off the API event loop. */
import { createPostgresDatabaseOwner, type DatabaseOwner } from '../adapters/database-owner.js';
import { withSpan } from '../obs/trace.js';
import { readPublishedManifestWithRevision } from '../graph/manifest-publication.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { executeGraphql, GraphqlRefusal, readErdProjection } from '../graph/graphql-execute.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { declareFileTextQueue, readFileTextByBlob } from '../knowledge/file-texts.js';
import { readProduct } from '../product/manifest.js';
import { productRepositoryId } from '../product/identity.js';
import { pinnedProductSources, sourceRange, type SourceRange } from '../knowledge/product-pinned-source.js';
import type { QueueService } from '../fill/queue.js';
import { openFillRunQueue } from '../fill/run-jobs.js';
import { join } from 'node:path';
import { ReadContext, type DiagramNeighbourhood } from '../graph/graphql-read.js';
import { templatesOf } from '../graph/product-templates.js';
import { diagramGraphOf, archifyDocument, likec4PictureOf, mermaidText, renderArchify, archifyFrame, appendToBody } from '../render/diagram.js';
import { DIAGRAM_DEPTH, DIAGRAM_AGGREGATE_ABOVE, DIAGRAM_MAX_BYTES, type DiagramAnswer } from '../render/diagram-render.js';
import type { ReadDescriptor, ReadWork } from '../render/read-worker.js';
import { erdOf } from '../render/erd.js';
import { erdMermaid } from '../render/erd-mermaid.js';
import { diagramFailurePage } from '../render/diagram-failure.js';
import { LOG_LEVELS, LOG_SOURCES, logsAnswer } from '../knowledge/logs.js';
import { here } from '../model/raise.js';

declare const self: Worker;
const stage = (name: string): void => self.postMessage({ kind: 'stage', stage: name });
// Exact picture inputs include all labels, links, folds and language-specific words. Reads still take a fresh snapshot.
const pictures = new Map<string, DiagramAnswer>();
const manifests = new Map<string, KindsManifest>();
/**
 * Answers by the graph's own write revision, checked before the read. `assertion.recorded_sequence` is assigned by the
 * database on every write and is unique, so its maximum names the revision a freshly read graph is at: the same
 * revision is the same graph, and a picture of it is the same picture (decision 0036, sections 7 and 8). The bounded
 * map keeps a warm read worker from paying the whole catalogue read again for a page it has just drawn; any write
 * moves the revision and the next request reads afresh.
 */
const warm = new Map<string, DiagramAnswer>();
async function graphRevision(owner: DatabaseOwner): Promise<string> {
  return await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
    const sql = 'SELECT coalesce(max(recorded_sequence),0)::text AS revision FROM assertion';
    span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
    const answer = await owner.run(tx => tx.query<{ revision: string }>(sql));
    span.setAttribute('db.rows', answer.rows.length);
    return answer.rows[0]!.revision;
  });
}
async function neighbourhood(owner: DatabaseOwner, folder: string, asked: Extract<ReadWork, {kind: 'diagram'}>): Promise<DiagramNeighbourhood | undefined> {
  return await owner.transaction('snapshot', async (tx) => {
    await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const statementSql = "SELECT set_config('statement_timeout', $1, true)";
      span.setAttribute('db.sql.bytes', Buffer.byteLength(statementSql));
      const answer = await tx.query(statementSql, [String(asked.deadlineMs ?? 30_000)]);
      span.setAttribute('db.rows', answer.rows.length);
      return answer;
    });
    const manifest = (await readPublishedManifestWithRevision(tx, {}, manifests))?.manifest;
    if (manifest === undefined) throw new Error(`${folder}/madarch/catalog.yaml:1: the graph holds no published manifest`);
    const published = publishedManifestOf(manifest);
    // Diagrams use entity labels and graph relations. Page templates are only needed by page resolvers.
    const context = new ReadContext(tx, manifest, published, folder, asked.request.lang, '', templatesOf([], new Map()));
    return await context.diagramNeighbourhood(asked.request.entity, asked.request.depth ?? DIAGRAM_DEPTH, asked.request.lang, asked.request.aggregateAbove ?? DIAGRAM_AGGREGATE_ABOVE);
  });
}
const rendererEvents = {
  started: (pid: number, folder: string) => self.postMessage({ kind: 'renderer', pid, folder }),
  stopped: () => self.postMessage({ kind: 'renderer' }),
};

async function erd(asked: Extract<ReadWork, {kind: 'diagram'}>, owner: DatabaseOwner | undefined, section: string): Promise<DiagramAnswer> {
  const { request, descriptor, deadlineMs } = asked;
  const lang = request.lang ?? 'en';
  stage('reading the relation projection');
  const projection = owner === undefined || descriptor === undefined ? undefined
    : await readErdProjection(owner, { folder: descriptor.folder, deadlineMs, manifests }, { ...request, section }).catch((error: unknown) => {
      if (error instanceof GraphqlRefusal && error.code === 'BAD_INPUT') return error;
      throw error;
    });
  if (projection instanceof GraphqlRefusal) return { status: 400, code: 'BAD_INPUT', error: projection.message };
  if (projection === undefined) {
    return { status: 404, code: 'FAILED', error: `${here()}: no published Archify ERD section "${section}" for entity ${request.entity}` };
  }
  const picture = erdOf(projection.edges, { title: projection.entity.label || projection.entity.id, lang, base: request.base ?? '', subject: projection.entity.id, hideIsolated: request.hideIsolated === true && projection.section.params['filterIsolated'] === true });
  const shell = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Archify ERD</title></head><body></body></html>';
  const constraints = projection.section.params['linkListTitle'] === undefined ? [] : picture.constraints;
  const isolated = picture.document.entities.length === 1 && picture.isolatedCount === 1;
  const state = projection.section.params['showDiagram'] === false ? 'disabled'
    : projection.section.params['hideWhenIsolated'] === true && isolated ? 'isolated'
      : picture.document.entities.length === 0 ? 'empty' : 'ready';
  const data = { constraints, isolatedCount: picture.isolatedCount };
  // Mermaid's own ERD text (ALX-2962): the same projection the archify page draws, answered as data so the renderer runs
  // in the reader's browser and the frame never has to be measured.
  if (request.format === 'mermaid') {
    return { status: 200, body: {
      format: 'mermaid', state, ...data, links: picture.links,
      source: state === 'ready' ? erdMermaid({ entities: picture.document.entities, relationships: picture.document.relationships }) : '',
    } };
  }
  const result = (html: string, state: 'ready' | 'empty' | 'disabled' | 'isolated' | 'failed', code?: 'TIMEOUT' | 'TOO_LARGE') =>
    appendToBody(html, `<script id="madarch-erd-data" type="application/json">${JSON.stringify({ state, ...data, code }).replaceAll('<', '\\u003c')}</script>`);
  if (state !== 'ready') return boundedHtml(result(shell, state));
  if (constraints.length > 0) {
    // The API owns the whole-read deadline and can kill this worker during layout.
    // Give it the complete textual result before starting the renderer.
    const fallback = boundedHtml(result(shell, 'failed', 'TIMEOUT'));
    if ('html' in fallback) self.postMessage({ kind: 'erd-fallback', answer: fallback });
  }
  stage('laying out (archify erd)');
  try {
    const html = await renderArchify(picture.document, undefined, { timeoutMs: deadlineMs, ...rendererEvents });
    const answer = boundedHtml(result(archifyFrame(html, picture), 'ready'));
    if ('html' in answer) return answer;
    const fallback = boundedHtml(result(shell, 'failed', 'TOO_LARGE'));
    return 'html' in fallback ? { ...fallback, diagnostic: answer.error } : answer;
  } catch (error) {
    const html = result(diagramFailurePage('Archify', lang), 'failed');
    const fallback = boundedHtml(html);
    return 'html' in fallback ? { ...fallback, status: 500, diagnostic: error instanceof Error ? error.message : String(error) } : fallback;
  }
}

function boundedHtml(html: string): Extract<DiagramAnswer, { html: string } | { error: string }> {
  return Buffer.byteLength(html) <= DIAGRAM_MAX_BYTES ? { status: 200, html }
    : { status: 200, code: 'TOO_LARGE', error: `${here()}: the diagram answer is over ${String(DIAGRAM_MAX_BYTES)} bytes` };
}

async function diagram(asked: Extract<ReadWork, {kind: 'diagram'}>, owner?: DatabaseOwner): Promise<DiagramAnswer> {
  if (asked.request.section !== undefined) return await erd(asked, owner, asked.request.section);
  const request = { entity: asked.request.entity, depth: asked.request.depth ?? DIAGRAM_DEPTH, aggregateAbove: asked.request.aggregateAbove ?? DIAGRAM_AGGREGATE_ABOVE, format: asked.request.format, lang: asked.request.lang ?? null, base: asked.request.base ?? '' };
  const warmKey = owner === undefined || asked.descriptor === undefined ? undefined : JSON.stringify(['diagram', asked.descriptor.folder, await graphRevision(owner), request]);
  const remembered = warmKey === undefined ? undefined : warm.get(warmKey);
  if (remembered !== undefined) return remembered;
  stage('reading the neighbourhood');
  const hood = owner === undefined ? asked.neighbourhood : await neighbourhood(owner, asked.descriptor!.folder, asked);
  if (hood === undefined) return { status: 404, code: 'FAILED', error: `${import.meta.path}:1: the graph holds no entity "${asked.request.entity}"` };
  stage('folding the neighbourhood');
  const graph = diagramGraphOf(hood, asked.request.depth ?? DIAGRAM_DEPTH, asked.request.aggregateAbove ?? DIAGRAM_AGGREGATE_ABOVE, asked.request.base ?? '');
  const key = JSON.stringify({ graph, format: asked.request.format, lang: asked.request.lang });
  const cached = pictures.get(key);
  if (cached !== undefined) {
    if (warmKey !== undefined) rememberPicture(warmKey, cached);
    return cached;
  }
  stage(`laying out (${asked.request.format})`);
  let answer: DiagramAnswer;
  if (asked.request.format === 'mermaid') {
    answer = { status: 200, body: { format: 'mermaid', entity: graph.entity, depth: graph.depth, folded: graph.folded, truncated: graph.truncated, source: mermaidText(graph) } };
  } else if (asked.request.format === 'likec4') {
    const liked = await likec4PictureOf(graph);
    answer = { status: 200, body: { format: 'likec4', entity: graph.entity, depth: graph.depth, folded: graph.folded, truncated: graph.truncated, workspace: liked.workspace, view: liked.view, links: liked.links, titles: liked.titles, root: liked.root } };
  } else {
    const document = await archifyDocument(graph, asked.request.lang);
    answer = { status: 200, html: await renderArchify(document, graph, { timeoutMs: asked.deadlineMs ?? 30_000, ...rendererEvents }) };
  }
  const bytes = Buffer.byteLength('html' in answer ? answer.html : JSON.stringify('body' in answer ? answer.body : answer));
  if (bytes > DIAGRAM_MAX_BYTES) return { status: 200, code: 'TOO_LARGE', error: `${import.meta.path}:1: the diagram answer is over ${String(DIAGRAM_MAX_BYTES)} bytes` };
  if (pictures.size >= 8) pictures.delete(pictures.keys().next().value!);
  pictures.set(key, answer);
  if (warmKey !== undefined) rememberPicture(warmKey, answer);
  return answer;
}

function rememberPicture(key: string, answer: DiagramAnswer): void {
  warm.set(key, answer);
  if (warm.size > 8) warm.delete(warm.keys().next().value!);
}
/**
 * The logs page's read inside the read worker (madarch-64o5.88): the same page of every log the product keeps, filtered
 * by the operation's arguments. It opens no database and reads no product file.
 */
function logsReaderOf(descriptor: ReadDescriptor): ((asked: Readonly<Record<string, unknown>>) => unknown) | undefined {
  if (descriptor.store === undefined || descriptor.knowledgeRoot === undefined) return undefined;
  // The product's own folder travels with the read: a location under it is the product's, even where the product stands
  // inside the engine checkout's own src or scripts (madarch-64o5.200).
  const paths = { store: descriptor.store, knowledgeRoot: descriptor.knowledgeRoot, product: descriptor.folder };
  return (asked) => {
    const sources = Array.isArray(asked['sources']) ? asked['sources'] : [];
    for (const name of sources) {
      if (typeof name !== 'string' || !(LOG_SOURCES as readonly string[]).includes(name)) throw new Error(`${import.meta.path}:1: "sources" is one of ${LOG_SOURCES.join(', ')}, got ${JSON.stringify(name)}`);
    }
    // The page states a filter it does not apply as an explicit null (madarch-64o5.200): the operation's variables carry
    // `level: null` for "All levels" and when the level filter is reset, and a nullable GraphQL argument hands that null
    // to the reader as it came. An absent filter and a null one are the same ask, so a null reads as absent.
    const level = asked.level ?? undefined;
    if (level !== undefined && (typeof level !== 'string' || !(LOG_LEVELS as readonly string[]).includes(level))) throw new Error(`${import.meta.path}:1: "level" is one of ${LOG_LEVELS.join(', ')}, got ${JSON.stringify(level)}`);
    const whole = (key: string): number | undefined => {
      const held = asked[key];
      return typeof held === 'number' && Number.isFinite(held) && held >= 0 ? Math.floor(held) : undefined;
    };
    const from = whole('from');
    const before = whole('before');
    const limit = whole('limit');
    const run = typeof asked['run'] === 'string' && asked['run'] !== '' ? asked['run'] : undefined;
    const text = typeof asked['q'] === 'string' ? asked['q'] : undefined;
    return logsAnswer(paths, {
      ...(sources.length === 0 ? {} : { sources: sources as import('../knowledge/logs.js').LogSourceName[] }),
      ...(level === undefined ? {} : { level: level as import('../knowledge/logs.js').LogLevel }),
      ...(run === undefined ? {} : { run }),
      ...(text === undefined ? {} : { q: text }),
      ...(from === undefined ? {} : { from }),
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    });
  };
}

/**
 * The worker's own owner, reused across messages (ALX-2181): a read worker answers many reads with one warm connection
 * pool instead of opening and closing a pool per message. The bound is the worker's share of the server's sessions: two
 * connections answer every read the API makes through one worker (a snapshot at a time, and the diagram's read beside
 * it), so four workers hold at most eight warm sessions where a pool default would hold forty.
 */
const OWNER_CONNECTIONS = 2;
let warmOwner: { readonly key: string; readonly owner: DatabaseOwner } | undefined;

async function ownerFor(connection: Parameters<typeof createPostgresDatabaseOwner>[0]): Promise<DatabaseOwner> {
  const key = JSON.stringify([connection.host, connection.port, connection.database, connection.user]);
  if (warmOwner?.key === key) return warmOwner.owner;
  await warmOwner?.owner.close().catch(() => undefined);
  warmOwner = undefined;
  const owner = await createPostgresDatabaseOwner({ ...connection, max: OWNER_CONNECTIONS });
  warmOwner = { key, owner };
  return owner;
}

self.onmessage = async (event: MessageEvent<ReadWork>) => {
  let texts: ReturnType<typeof fileTextOf> | undefined;
  try {
    const asked = event.data;
    const owner = asked.descriptor === undefined ? undefined : await ownerFor(asked.descriptor.connection);
    let answer: unknown;
    if (asked.kind === 'graphql') {
      texts = fileTextOf(asked.descriptor);
      answer = await executeGraphql(owner!, { folder: asked.descriptor.folder, deadlineMs: asked.deadlineMs ?? 30_000, manifests, readText: texts.read, readPinnedText: texts.pinned, ...(texts.identity === undefined ? {} : { sourceProduct: texts.identity }), logs: logsReaderOf(asked.descriptor) }, asked.operation);
    } else answer = await diagram(asked, owner);
    await texts?.close();
    self.postMessage({ kind: 'read-complete', answer });
  } catch (error) {
    await texts?.close().catch(() => undefined);
    self.postMessage({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};

/**
 * The read a page's `source` field answers with (decision 0037): the file's blob comes from the graph, and the bytes come
 * from the store's one queue, which the fill role answers. The read worker holds the store's connection, so it asks the
 * queue itself, and no working copy is opened.
 *
 * The queue stands on a database owner of its own, opened with the first `source` read and closed with the message: a
 * `pg-boss` queue cannot stand inside the read-only snapshot `executeGraphql` holds — its work would be invisible to the
 * fill role until the commit, and the owner refuses a queue opened inside its own transaction (`OwnWorkError`). A page
 * that reads no source opens nothing and pays nothing.
 */
let sourceMemo: { folder: string; seq: number; lookup: ReturnType<typeof pinnedProductSources> } | undefined;

function fileTextOf({ connection, folder: product, sourceRevisions }: ReadDescriptor) {
  let queueOwner: DatabaseOwner | undefined;
  let opened: Promise<QueueService> | undefined;
  const queue = async (): Promise<QueueService> => {
    queueOwner ??= await createPostgresDatabaseOwner(connection);
    opened ??= openFillRunQueue(queueOwner).then(async (held) => { await declareFileTextQueue(held); return held; });
    return await opened;
  };
  const held = readProduct(product);
  const identity = held.ok ? { own: productRepositoryId(held.product), linked: held.product.repos.map(repo => repo.name) } : undefined;
  const read = async (ask: { readonly repository: string; readonly path: string; readonly blob: string; readonly moved: boolean; readonly from: number; readonly to?: number; readonly fromColumn?: number }) => {
    if (!identity?.linked.includes(ask.repository)) return undefined;
    return await readBlob(ask.repository, join(product, 'repos', ask.repository), ask.blob, ask);
  };
  const readBlob = async (repository: string, root: string, blob: string, range: { moved: boolean; from: number; fromColumn?: number; to?: number }) => {
    const answer = await readFileTextByBlob(await queue(), { product, repository, root, blob, from: range.from, fromColumn: range.fromColumn ?? null, to: range.to ?? null });
    return { ...answer, blob, from: range.from, ...(range.moved ? { moved: true } : {}) };
  };
  const pinned = async (repository: string, path: string, exclude: readonly string[], range: SourceRange) => {
    if (!held.ok || sourceRevisions === undefined) return undefined;
    if (sourceMemo?.folder !== product || sourceMemo.seq !== sourceRevisions.seq) {
      sourceMemo = { folder: product, seq: sourceRevisions.seq, lookup: pinnedProductSources(held.product, sourceRevisions.commits) };
    }
    const entry = await sourceMemo.lookup(repository, path, exclude);
    if (entry === undefined) return undefined;
    return await readBlob(repository, entry.pin.root, entry.blob, sourceRange(entry.blob, range));
  };
  return { identity, read, pinned, close: async () => { await queueOwner?.close(); } };
}
