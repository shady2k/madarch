import { delegatedAccess, type DelegatedAccess } from '../adapters/delegated-access.js';
import type { InstallationOwnerName } from '../local-sign-in.js';
import { allowsOperation, allowsProduct } from '../delegated-access.js';
import { failure } from '../operations/contract.js';
import { mountOperations, operationResponse } from './operations.js';
import { invalidRequest, queryRefusal } from './request-validation.js';
import { operationPathValue, suppliedAuthorship } from '../operations/contract.js';
import { Hono, type Context } from 'hono';
import { startupChildEnv } from '../obs/startup-context.js';
import { startupBegin } from '../obs/log.js';
/** The bound after which a request still running is reported. */
export function watchdogBound(env: Readonly<Record<string, string | undefined>>): number {
  const named = Number(env.MADARCH_WATCHDOG_MS ?? '');
  return Number.isFinite(named) && named > 0 ? named : 5_000;
}

/**
 * The server's HTTP layer: one Hono app over Bun's own server (decisions
 * 0008 and 0042), with the ways in (`POST /models`, `POST /views`,
 * `POST /sources`, `GET /sources`) registered as its routes, so the next
 * one slots in beside them and authentication can later be added as one
 * layer in front of them, without reshaping either (decision 0012). `POST /sources` is the
 * rename claim: it binds a new name to the id a source already has, and
 * the old name — retired — never grows a second source.
 *
 * Every refusal is JSON `{"error": {"message", "field"?, "accepted"?}}`
 * with 400, 404, 405, 409 or 413; a failure of the server itself is 500,
 * its cause logged at error level, the answer saying it failed without
 * leaking a stack. The store's own refusals (a commit already stored
 * under another model or time) are the history's errors mapped onto 409.
 *
 * One line per request goes to the logger: method, path, status, the
 * source when the request names one, and milliseconds; a refusal adds its
 * message. No model content is ever logged.
 *
 * The body limit is checked twice on purpose: the `content-length` header
 * refuses an over-large body before a byte is read, and the byte count of
 * the read text catches a lying or absent header. Bodies past Bun's own
 * default (128 MB) are never reached by honest clients; a client that
 * lies by omission costs one read, then is refused.
 */
import { requestHistoryPreparation, requestHistoryRename } from '../product/store-preparation.js';
import { existsSync, statSync } from 'node:fs';
import { closeTrace, flushTraceExport, openTrace, runInTrace, withSpan, type TraceRun, withSpanSync } from '../obs/trace.js';
import { watchRequest } from './watchdog.js';
import { requestStage } from './stage.js';
import { log as logEvent } from '../obs/log.js';
import { rawRetentionOf } from '../knowledge/settings.js';
import { setPriority } from 'node:os';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Value } from 'typebox/value';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { Clock } from '../history-types.js';
import type { AsyncQueryDatabase } from '../query-types.js';
import type { CompiledModel } from '../model/compile.js';
import { CompiledModel as CompiledModelSchema } from '../model/compiled-schema.js';
import { byCodePoint } from '../model/order.js';
import { renderAsyncOneViewLikeC4, renderAsyncOneViewMermaid, type OneViewError, type OneViewRequest } from '../render/one-view.js';
import type { Graphs } from './graphs.js';
import { createGraphs } from './graphs.js';
import type { SourceStoreResult, SourceStores } from './sources.js';
import { createSourceStores, sourceNameProblem } from './sources.js';
import { API, productWikiBase } from '../knowledge/addresses.js';
import { createWikiPart, serveAppAssets, type WikiPart } from './wiki-app.js';
import { productsHomePage, type HomeProduct } from './home-page.js';
import { MANIFEST_FILE, readProductLocation } from '../product/manifest.js';
import { isExistingDirectoryWithoutManifest } from '../product-wiki/manifestless.js';
import { listProducts } from '../product/list.js';
import { basename } from 'node:path';
import { selfCommand } from '../product/self-command.js';
import { productsHome, settingsEnvForProductsHome } from '../product/home.js';
import { KnowledgeHost, type AgentFactory, type KnowledgeProductOptions } from '../knowledge/product.js';
import { createKnowledgePart, type KnowledgePart } from './knowledge.js';
import { manifestPublicationReady } from '../product/manifest-publication-state.js';
import { stripEngineLocation } from './engine-location.js';
import { browserAuthorization, type BrowserAuthorization } from '../adapters/browser-authorization.js';
import { prepareBrowserAuthorization } from '../adapters/schemas/browser-authorization.js';
import { createHttpAccess, warnInsecureNetworkListener, type ClassifiedHttpRoute, type HttpActor } from './browser-authorization.js';

/** The largest body the server reads: 50 MB, far past any compiled model sent so far. */
const MAX_BODY_BYTES = 50 * 1024 * 1024;
const gzipBody = promisify(gzip);
const GZIP_TYPES = new Set(['text/css', 'text/html', 'text/javascript', 'application/json', 'image/svg+xml']);
const GZIP_ASSET_LIMIT = 24;
const GZIP_ASSET_MAX_BYTES = 2 * 1024 * 1024;

/** Compress public build assets and rendered diagrams after the products home has rewritten their links. */
async function compressWikiResponse(request: Request, response: Response, assets: Map<string, Promise<Buffer>>): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const productEnd = pathname.startsWith('/products/') ? pathname.indexOf('/', '/products/'.length) : -1;
  const path = productEnd < 0 ? pathname : pathname.slice(productEnd);
  if (request.method !== 'GET' || response.status !== 200 || response.body === null || response.headers.has('content-encoding')
    || (!path.startsWith('/assets/') && path !== '/render/diagram')) return response;
  const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (type === undefined || !GZIP_TYPES.has(type)) return response;

  const vary = response.headers.get('vary')?.toLowerCase().split(',').map(value => value.trim()) ?? [];
  if (!vary.includes('accept-encoding') && !vary.includes('*')) response.headers.append('vary', 'Accept-Encoding');
  const encodings = new Map<string, number>();
  for (const item of (request.headers.get('accept-encoding') ?? '').toLowerCase().split(',')) {
    const [name, ...parameters] = item.split(';');
    const weight = parameters.map(value => value.trim()).find(value => value.startsWith('q='));
    const quality = weight === undefined ? 1 : Number(weight.slice(2));
    encodings.set(name!.trim(), quality > 0 && quality <= 1 ? quality : 0);
  }
  if ((encodings.get('gzip') ?? encodings.get('*') ?? 0) === 0) return response;

  const body = new Uint8Array(await response.arrayBuffer());
  if (body.byteLength < 1024) return new Response(body, response);
  // Both URL forms serve the same build. Key by bytes so an in-place rebuild also invalidates the cache.
  const key = path.startsWith('/assets/') && body.byteLength <= GZIP_ASSET_MAX_BYTES
    ? createHash('sha256').update(body).digest('hex') : undefined;
  let pending = key === undefined ? undefined : assets.get(key);
  if (pending === undefined) {
    pending = gzipBody(body);
    if (key !== undefined) {
      assets.set(key, pending);
      if (assets.size > GZIP_ASSET_LIMIT) assets.delete(assets.keys().next().value!);
      void pending.catch(() => { if (assets.get(key) === pending) assets.delete(key); });
    }
  }
  const compressed = await pending;
  if (compressed.byteLength >= body.byteLength) return new Response(body, response);
  response.headers.set('content-encoding', 'gzip');
  response.headers.delete('content-length');
  return new Response(new Uint8Array(compressed), response);
}

/** The only protocol version this server speaks. */
const PROTOCOL_VERSION = 1;

/** The supported protocol version range. */
const PROTOCOL_ACCEPTED = '[1, 1]';

/** What the server tells a sender whose `committedAt` it refused. */
const ISO_ACCEPTED = 'an ISO 8601 time with a UTC offset, like 2026-09-30T12:34:56Z or 2026-09-30T12:34:56+02:00';

/** What the server tells a requester whose `format` it refused. */
const FORMAT_ACCEPTED = '"mermaid" or "likec4"';

/** What the server tells a requester whose `depth` it refused. */
const DEPTH_ACCEPTED = 'a whole number from 1';

/** The command that sends a model, named in the answer to a source never sent; the command itself lands with the skill's send step. */
const SEND_COMMAND = "bun scripts/send-model.ts <repository> --server <this server's address>";

export interface ServerOptions {
  /** Notify the daemon immediately before startup operations. */
  startupPhase?: (phase: 'browser-authorization' | 'listener') => void;
  /** Each render or GraphQL request's own budget in milliseconds; 30 seconds by default. */
  readDeadlineMs?: number;
  /** The machine-local state folder for the per-source histories and sidecars, outside the product repository; required with the model routes, left out when only a product wiki is served. */
  dataFolder?: string;
  /** Shared owner of the server's graph-query database. Required with `dataFolder`; the caller opens it — a store's own server, or a server a connection string names. `startServer` owns and closes it. */
  queryDatabase?: AsyncQueryDatabase;
  /** The product folder served as its wiki: read once, then read fresh at every ask — never written, never asked a git question. */
  productFolder?: string;
  /** Products home for a single server with per-product URL prefixes. */
  productHome?: string;
  /** Serving-only opt-in for an existing directory with no manifest; defaults to strict product recognition. */
  allowNoManifest?: boolean;
  /** The folder the app's built files served from (stage 2's build); without it only the API answers. */
  appFolder?: string;
  /**
   * The environment the wiki's own settings are read from — the diagram tab shown
   * first (`MADARCH_WIKI_DIAGRAM`, madarch-tzte.23.4) and the cache root the
   * generated diagram documents stand in (`MADARCH_WIKI_CACHE`). The process's own
   * when it is left out.
   */
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * The folder the knowledge wikis' graph stores live under, one folder per
   * product id (decision 0029): `<products home>/.madarch/knowledge` when it is
   * left out. A store is opened when its product's wiki is first asked for.
   */
  knowledgeRoot?: string;
  daemonStartedAt?: number;
  directFillRunId?: (productFolder: string) => string | undefined;
  /**
   * Starts the agent that writes a product's pages when its fill runs with an agent chosen
   * (madarch-m38l.3). Left out, the chosen agent's ACP adapter is started; tests give a scripted one.
   */
  knowledgeAgentFactory?: AgentFactory;
  /** Asks an agent which models it offers; tests inject, the production one starts the agent's ACP adapter. */
  knowledgeChoicesQuery?: KnowledgeProductOptions['choicesQuery'];
  /**
   * Whether this process starts the fill role beside itself (madarch-8bdc.9): `madarch daemon-serve` runs the api role here and
   * one fill as a child of the same binary at a lower scheduling priority, so a local run behaves as a server's does. A
   * process that is itself the fill role (`MADARCH_ROLE=api`) starts none, and neither does a test that starts its own.
   */
  fillProcess?: boolean;
  /** The address to listen on; `127.0.0.1` unless said otherwise (decision 0012). */
  host?: string;
  /** The listener's TLS certificate and key, when this process terminates HTTPS itself. */
  tls?: Bun.TLSOptions;
  /** Fixed external HTTPS origin of a reverse proxy on this machine. */
  publicOrigin?: URL;
  /** The port to listen on; 4180 by default, 0 for a free port. */
  port?: number;
  /** Supplies recorded time; tests inject a fake clock. */
  clock?: Clock;
  /**
   * The CLI fill's orchestrator, when this process owns one (decision 0027): the
   * background server creates it, holds it for the life of the process and
   * stops it here.
   *
   */
  orchestrator?: { stop(): Promise<void> };
  /** Where request lines go; standard output by default. */
  log?: (line: string) => void;
  /** Where error-level lines go; standard error by default. */
  errorLog?: (line: string) => void;
}

export interface StartedServer {
  hostname: string;
  port: number;
  /** The base URL, no trailing slash. */
  url: string;
  routes(): readonly ClassifiedHttpRoute[];
  /** Prepare the Problems badge from a committed catalogue before it is announced to readers. */
  prepareProblemCount(productFolder: string, signal: AbortSignal): Promise<void>;
  /** Stops serving and closes the graphs and the sources' histories. */
  stop(): Promise<void>;
}

/** One refusal's content, the shape the error answers carry. */
export interface Refusal {
  message: string;
  field?: string;
  accepted?: string;
  conflict?: { field: string; current: unknown; author: string };
  /**
   * The refusal's own machine-readable name, when the route has one (`graph-pages/no-such-node`),
   * so a client can branch on what went wrong instead of reading the words. It rides in the
   * error envelope beside the message.
   */
  code?: string;
  /**
   * The same refusal as the log line may carry it — field paths, never
   * model values. Left out, the message itself is safe to log: it quotes
   * only request-field values, and no model content.
   */
  logMessage?: string;
}

/**
 * The answer-making the wiki part is given: the same shapes the handler
 * itself replies with, handed over so the wiki's refusals are built in one
 * place beside the model routes'. The wiki's refusal body is held flat as
 * `{"message"}` — held **beside** this project's own {"error": {...}}
 * envelope, both in one body — because the app's reader
 * (wiki/app/src/api.ts) reads the message from the body's top level, and
 * a reader of this server's refusals still finds the usual envelope even
 * in a wiki answer.
 */
export interface ReplyMaker {
  json: (status: number, body: unknown) => Response;
  refused: (status: number, error: Refusal) => Handled;
}

/** The manifest a product is opened from, as the products home keys its entries: its modification time, or -1 when it cannot be read. */
function manifestStampOf(folder: string): number {
  try {
    return withSpanSync('fs.stat', { 'file.path': joinPath(folder, MANIFEST_FILE) }, (span) => {
      const held = statSync(joinPath(folder, MANIFEST_FILE));
      span.setAttribute('file.bytes', held.size);
      return held;
    }).mtimeMs;
  } catch {
    return -1;
  }
}

/**
 * Whether the entry the products home holds for a product is the one to keep (madarch-tzte.23.8).
 * A refresh that re-opened every product would drop the answers its handler built — the
 * Architecture bundle, the page set's bodies — every few seconds, and a reader who pauses between
 * pages would pay a render on every page. A product's pages are still read fresh at every ask, so
 * only the manifest decides: the one the entry was opened from, or a new entry. A manifest that
 * cannot be read (-1) is opened again, so its refusal is logged and the product stands unserved.
 */
export function keepsProductEntry<T extends { readonly manifest: number }>(held: T | undefined, manifest: number): held is T {
  return held !== undefined && manifest >= 0 && held.manifest === manifest;
}

/** A plain JSON answer. */
function makeJson(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

/** A wiki refusal keeps engine locations in the request log and product locations in the response. */
function wikiRefused(status: number, error: Refusal): Handled {
  const { logMessage, ...clientError } = error;
  const message = stripEngineLocation(error.message);
  return { response: Response.json({ message, error: { ...clientError, message } }, { status }), refusal: logMessage ?? error.message };
}

/** What one route's handling produced, beside the answer itself: what the log line names. */
export interface Handled {
  response: Response;
  /** The source the request named, when it named one. */
  source?: string;
  /** The refusal's message, when the answer is a refusal. */
  refusal?: string;
}

/** A sent store request, every field checked and parsed. */
interface SentStore {
  source: string;
  commit: string;
  /** The commit time, parsed from the request's ISO 8601 text to UTC epoch milliseconds. */
  committedAtMs: number;
  model: CompiledModel;
}

/** A view request, every field checked and parsed; `depth` carries its default of 1. */
interface AskedView {
  source: string;
  element?: string;
  depth: number;
  format: 'mermaid' | 'likec4';
}

/** A rename claim, every field checked and parsed. */
interface ClaimedRename {
  /** The id the server assigned the source on its first send. */
  id: string;
  /** The source's new name. */
  source: string;
}

export async function startServer(options: ServerOptions): Promise<StartedServer> {
  const queryDatabase = options.queryDatabase;
  if (options.dataFolder === undefined && options.productFolder === undefined && options.productHome === undefined) {
    await queryDatabase?.close().catch(() => {});
    throw new Error("the server is started with neither a data folder nor a product folder: give --data <folder> for the sources' histories, --product <folder> for a product's wiki, or both");
  }
  if (options.dataFolder !== undefined && options.queryDatabase === undefined) {
    throw new Error('the server model routes need a shared graph-query database owner: pass queryDatabase explicitly (a store\'s own server, or a server a connection string names); dataFolder selects only the source-history folder');
  }
  if (options.dataFolder === undefined && options.queryDatabase !== undefined) {
    await queryDatabase?.close().catch(() => {});
    throw new Error('a shared graph-query database owner is only used with the model routes: give dataFolder with queryDatabase');
  }
  let product: { name: string; folder: string } | undefined;
  let appFolder = options.appFolder;
  try {
    if (options.productFolder !== undefined) {
      const read = readProductLocation(options.productFolder);
      if (read.ok) product = read.product;
      else if (options.allowNoManifest === true && isExistingDirectoryWithoutManifest(options.productFolder)) {
        product = { name: basename(options.productFolder), folder: options.productFolder };
      } else throw new Error(`the product ${JSON.stringify(options.productFolder)} cannot be served as a wiki: ${read.message} (${read.file}, line ${read.line})`);
    }
    if ((options.productFolder !== undefined || options.productHome !== undefined) && appFolder === undefined) {
      const candidate = joinPath(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wiki', 'app', 'dist');
      if (existsSync(joinPath(candidate, 'index.html'))) appFolder = candidate;
      else {
        const subject = options.productFolder !== undefined ? `the product ${JSON.stringify(options.productFolder)} cannot be served as a wiki: ` : '';
        throw new Error(`${subject}the app's built files are not at ${JSON.stringify(candidate)} — build the app first (bun install --frozen-lockfile && bun run build in wiki/app), or name the built folder with the app folder option`);
      }
    }
  } catch (error) {
    await queryDatabase?.close().catch(() => {});
    throw error;
  }
  const clock: Clock = options.clock ?? { now: () => Date.now() };
  // The writer is the safe place: every line is escaped here once, so a
  // control character in a request field, a commit id or a cause can
  // never split a line again.
  const sink = options.log ?? ((line: string) => console.log(line));
  const errorSink = options.errorLog ?? ((line: string) => console.error(line));
  const log = (line: string) => sink(escapeControlCharacters(line));
  const errorLog = (line: string) => errorSink(escapeControlCharacters(line));
  const env = options.env ?? process.env;
  /**
   * The home this server serves: the products home it was given, or, for one product's wiki, the folder that product
   * stands in — the same home its fill role is started with (madarch-8bdc.12: a role started with the default home
   * watched a home nothing served).
   */
  const serveHome = options.productHome ?? (options.productFolder === undefined ? productsHome(env as Record<string, string | undefined>) : dirname(options.productFolder));
  const settingsEnv = settingsEnvForProductsHome(serveHome, env);
  // The server's own trace: one span per request and the spans of the work a request asks for, kept beside
  // the state the server itself holds. A server told of no folder keeps none.
  const obsFolder = options.dataFolder ?? options.knowledgeRoot;
  const obsTrace = obsFolder === undefined ? undefined : openTrace({
    store: obsFolder, runId: `server-${String(process.pid)}`, retention: rawRetentionOf(settingsEnv), rolling: true,
  });
  let sources: SourceStores | undefined;
  try {
    if (options.dataFolder !== undefined) await requestHistoryPreparation(options.dataFolder);
    sources = options.dataFolder === undefined ? undefined : await createSourceStores({ dataFolder: options.dataFolder, clock, log,
      prepareHistory: async (database) => await requestHistoryPreparation(options.dataFolder!, database),
      renameHistory: async (from, to) => await requestHistoryRename(options.dataFolder!, from, to),
    });
  } catch (error) {
    await queryDatabase?.close().catch(() => {});
    throw error;
  }
  const graphs = sources === undefined || queryDatabase === undefined
    ? undefined
    : createGraphs({ historyOf: (source) => sources.historyOf(source), database: queryDatabase });
  // Each product's knowledge wiki (decision 0029): its own graph store, opened on its first ask and closed with the server.
  const knowledgeHost = new KnowledgeHost(options.knowledgeRoot ?? joinPath(serveHome, '.madarch', 'knowledge'), undefined, { env, errorLog, fillQueued: true, daemonStartedAt: options.daemonStartedAt, directFillRunId: options.directFillRunId, ...(options.readDeadlineMs === undefined ? {} : { readDeadlineMs: options.readDeadlineMs }), ...(process.env.MADARCH_SNAPSHOT_MS === undefined ? {} : { snapshotMs: Number(process.env.MADARCH_SNAPSHOT_MS) }), ...(options.knowledgeAgentFactory === undefined ? {} : { agentFactory: options.knowledgeAgentFactory }), ...(options.knowledgeChoicesQuery === undefined ? {} : { choicesQuery: options.knowledgeChoicesQuery }) });
  /** A browser opening a page of a wiki starts that product's reader at once, so the page's own requests find it started; a probe or a script does not. */
  const opensPage = (request: Request): boolean => request.method === 'GET' && (request.headers.get('accept') ?? '').includes('text/html');
  let productNames: () => { name: string; folder: string }[] = () => (product === undefined ? [] : [{ name: product.name, folder: basename(product.folder) }]);
  const knowledgeOf = (productFolder: string): KnowledgePart =>
    createKnowledgePart({ json: makeJson, refused: wikiRefused, errorLog }, knowledgeHost.of(productFolder), () => productNames(), settingsEnv);
  const handle = createHandler({
    accessStore: () => tokens,
    authorization: () => authorization,
    env,
    sources,
    graphs,
    log,
    errorLog,
    ...(obsTrace === undefined ? {} : { trace: obsTrace }),
    wiki: product === undefined ? undefined : createWikiPart(makeJson, wikiRefused, knowledgeHost.of(product.folder).changes, appFolder),
    appFolder,
    knowledge: product === undefined ? undefined : knowledgeOf(product.folder),
    opened: product === undefined ? undefined : (request) => { if (opensPage(request) && manifestPublicationReady(product.folder)) knowledgeHost.of(product.folder).warm(); },
  });
  // The products home is served by one server: the home page lists the
  // products, and each product's wiki answers under `/products/<folder>/`.
  // The wiki app derives that prefix from its own address (app-base), so the
  // only server-side rewriting is the app shell's absolute asset references.
  // The home is re-read when its folder changes and at most every few
  // seconds, so a product created after the server started is served without
  // a restart, and no request pays for a re-read when nothing changed.
  /**
   * One product's entry: the handler that serves it, and the manifest it was opened from. A product
   * whose manifest is unchanged keeps its handler across a refresh; pages are read from the graph.
   */
  interface ProductEntry { product: { name: string; folder: string }; handler: ServerHandler; manifest: number }
  const productHome = options.productHome;
  const productEntries = new Map<string, ProductEntry>();
  let homeStamp = -1;
  let lastRefresh = 0;
  if (productHome !== undefined) productNames = () => { refreshProducts(); return [...productEntries.entries()].map(([folder, entry]) => ({ name: entry.product.name, folder })).sort((a, b) => byCodePoint(a.folder, b.folder)); };
  const refreshProducts = (): void => {
    if (productHome === undefined) return;
    let stamp = -1;
    try { stamp = withSpanSync('fs.stat', { 'file.path': productHome }, (span) => {
      const held = statSync(productHome);
      span.setAttribute('file.bytes', held.size);
      return held;
    }).mtimeMs; } catch { stamp = -1; }
    if (stamp === homeStamp && Date.now() - lastRefresh < 5000) return;
    homeStamp = stamp;
    lastRefresh = Date.now();
    const listed = listProducts({ home: productHome });
    if (listed.outcome !== 'listed') {
      errorLog(`the products home ${productHome} could not be listed: ${listed.message}`);
      return;
    }
    const next = new Map<string, ProductEntry>();
    const toServe = listed.products.map((item) => ({ folder: item.folder }));
    for (const item of toServe) {
      const name = basename(item.folder);
      const manifest = manifestStampOf(item.folder);
      const held = productEntries.get(name);
      // A product whose manifest is the one its entry was opened from keeps that entry: re-opening
      // every product on every refresh drops the answers it holds, and this refresh runs whenever a
      // request arrives more than five seconds after the last one — a reader who pauses between
      // pages would then pay a render on every page (madarch-tzte.23.8). A page is still read fresh
      // at every ask from graph opinions; a product created, removed or moved, and
      // a rewritten manifest, is a new or absent entry.
      if (keepsProductEntry(held, manifest)) {
        next.set(name, held);
        continue;
      }
      const opened = readProductLocation(item.folder);
      if (!opened.ok) {
        errorLog(`the product ${JSON.stringify(item.folder)} cannot be served as a wiki: ${opened.message}`);
        continue;
      }
      next.set(name, {
        product: opened.product,
        manifest,
        handler: createHandler({ accessStore: () => tokens, authorization: () => authorization, env, sources, graphs, log, errorLog, ...(obsTrace === undefined ? {} : { trace: obsTrace }), wiki: createWikiPart(makeJson, wikiRefused, knowledgeHost.of(item.folder).changes, appFolder), appFolder, knowledge: knowledgeOf(item.folder) }),
      });
    }
    productEntries.clear();
    for (const [name, entry] of next) productEntries.set(name, entry);
  };
  /**
   * The root opens a product's wiki; the product is chosen only in the wiki's own selector at the top
   * left (decision 0029; madarch-m38l.4). One product: it is opened. Several: the one this browser
   * opened last (the `madarch-last-product` cookie the product's pages set), else the one whose
   * manifest changed most recently, ties broken by code point. A home with no product answers a plain
   * page that says what to do.
   */
  const LAST_PRODUCT_COOKIE = 'madarch-last-product';
  const lastProductCookie = (request: Request): string | undefined => {
    for (const part of (request.headers.get('cookie') ?? '').split(';')) {
      const [key, ...value] = part.trim().split('=');
      if (key !== LAST_PRODUCT_COOKIE) continue;
      try {
        const last = decodeURIComponent(value.join('='));
        if (productEntries.has(last)) return last;
      } catch { /* a cookie that is not a product folder opens the most recently changed one */ }
    }
    return undefined;
  };
  const productToOpen = (request: Request): string | undefined => {
    refreshProducts();
    const all = [...productEntries.keys()].sort(byCodePoint);
    if (all.length === 0) return undefined;
    if (all.length === 1) return all[0];
    const last = lastProductCookie(request);
    if (last !== undefined) return last;
    return all.reduce((best, name) => (productEntries.get(name)!.manifest > productEntries.get(best)!.manifest ? name : best), all[0]!);
  };
  const rootPage = (request: Request): Response => {
    const name = productToOpen(request);
    if (name === undefined) {
      return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Madarch</title></head><body><p>No product is served yet: run <code>madarch init [folder]</code> to start a product.</p></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (opensPage(request) && manifestPublicationReady(productEntries.get(name)!.product.folder)) knowledgeHost.of(productEntries.get(name)!.product.folder).warm();
    return new Response(null, { status: 302, headers: { location: productWikiBase(name) + '/', 'cache-control': 'no-store' } });
  };
  /** One built app file at the home's own /assets and /fonts: the stylesheet of a product's wiki names its fonts by absolute path; anything else is a named 404, never an app shell. */
  const serveHomeAssets = (request: Request, pathname: string): Response => {
    const answered = appFolder === undefined ? undefined : serveAppAssets(appFolder, pathname);
    if (answered !== undefined) return answered;
    if (appFolder === undefined) return notServedFor(request, `this server serves a products home: each product's wiki answers under /products/<folder>/`);
    return notServedFor(request, `no built app file answers "${pathname}" under the app folder ${JSON.stringify(appFolder)}: the wiki reads the styles and fonts the app's own build ships`);
  };
const notServed = (message: string): Response => Response.json({ message }, { status: 404 });
  /** A browser asked for a page; an API client did not. */
  const wantsHtml = (request: Request): boolean => (request.headers.get('accept') ?? '').toLowerCase().includes('text/html');
  /** The products the home serves, for the page that names them with links. */
  const homeProducts = (): HomeProduct[] => {
    refreshProducts();
    return [...productEntries.entries()].map(([folder, entry]) => ({ name: entry.product.name, folder }));
  };
  /**
   * An address the home does not serve: a browser gets a page in its language that names the products with links,
   * an API client the JSON it reads (madarch-64o5.98).
   */
  const notServedFor = (request: Request, message: string): Response => {
    if (!wantsHtml(request)) return notServed(message);
    const acceptLanguage = request.headers.get('accept-language');
    return new Response(productsHomePage({ path: new URL(request.url).pathname, products: homeProducts(), ...(acceptLanguage === null ? {} : { acceptLanguage }) }), {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  };
  /** The app shell's absolute asset references must answer under the product's own prefix. */
  const withProductPrefix = async (response: Response, prefix: string): Promise<Response> => {
    if (!(response.headers.get('content-type') ?? '').includes('text/html')) return response;
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    // The faces are served at the home's root, where the stylesheet names them: the preload names the same address, or the font is fetched twice.
    const html = (await response.text()).replaceAll('="/', `="${prefix}/`).replaceAll(`href="${prefix}/fonts/`, 'href="/fonts/');
    return new Response(html, { status: response.status, headers });
  };
  /**
   * The products home's own Hono app: the page that opens a product, the
   * app's built files at the home's root, the products its selector offers,
   * and each product's wiki under `/products/<folder>/`, forwarded to the
   * product's own handler. A new home address is one more registration.
   */
  const homeApp = new Hono<{ Bindings: { actor: HttpActor } }>();
  const delegatedRefusal = () => operationResponse(failure('FORBIDDEN', 'The delegated grant does not cover this resource.'));
  /** Hand one request under `/products/<folder>/…` to that product's own app, under the product's address prefix. */
  const forwardToProduct = async (request: Request, actor: HttpActor): Promise<Response> => {
    const url = new URL(request.url);
    const afterPrefix = url.pathname.slice('/products/'.length);
    const slash = afterPrefix.indexOf('/');
    const rawName = slash < 0 ? afterPrefix : afterPrefix.slice(0, slash);
    let name: string;
    try { name = decodeURIComponent(rawName); }
    catch { return invalidRequest('/product', 'Supply a product folder name with valid URL encoding.'); }
    if (!operationPathValue.safeParse(name).success) return invalidRequest('/product', 'Supply a valid product folder name.');
    if (actor.kind === 'delegated' && !allowsProduct(actor.grant.rights, name)) return delegatedRefusal();
    refreshProducts();
    const entry = productEntries.get(name);
    if (actor.kind === 'delegated' && entry === undefined) return delegatedRefusal();
    if (entry === undefined) return notServedFor(request, `no product ${JSON.stringify(name)} is served: the products are listed at ${new URL('/', url).href}`);
    if (actor.kind === 'person' && opensPage(request) && manifestPublicationReady(entry.product.folder)) knowledgeHost.of(entry.product.folder).warm();
    const rest = slash < 0 ? '/' : afterPrefix.slice(slash).replace(/\/{2,}/g, '/');
    const forwardedUrl = new URL(url);
    forwardedUrl.pathname = rest;
    const forwarded = new Request(forwardedUrl, request);
    // The product's own address prefix, for the pages it answers: its handler sees the path after the prefix, so a
    // diagram's links could not otherwise stand under it (madarch-64o5.98).
    const base = productWikiBase(name);
    forwarded.headers.set('x-madarch-base', base);
    let answered = await withProductPrefix(await entry.handler.authenticated(forwarded, actor), base);
    // A browser that reaches a path the product's wiki does not serve gets the home's page, never the API's JSON.
    if (actor.kind === 'person' && wantsHtml(request) && answered.status === 404 && (answered.headers.get('content-type') ?? '').includes('application/json')) {
      answered = notServedFor(request, `the wiki of the product ${JSON.stringify(name)} serves no such path`);
    }
    // The page a reader opens is the product this browser opens at the root next time.
    if ((answered.headers.get('content-type') ?? '').includes('text/html') && answered.status === 200) answered.headers.append('set-cookie', `${LAST_PRODUCT_COOKIE}=${encodeURIComponent(name)}; Path=/; Max-Age=31536000; SameSite=Lax`);
    return answered;
  };
  homeApp.all('/', (context) => context.env.actor.kind === 'delegated' ? delegatedRefusal() : rootPage(context.req.raw));
  homeApp.all('/assets', (context) => context.env.actor.kind === 'delegated' ? delegatedRefusal() : serveHomeAssets(context.req.raw, new URL(context.req.raw.url).pathname));
  homeApp.all('/assets/*', (context) => context.env.actor.kind === 'delegated' ? delegatedRefusal() : serveHomeAssets(context.req.raw, new URL(context.req.raw.url).pathname));
  homeApp.all('/fonts/*', (context) => context.env.actor.kind === 'delegated' ? delegatedRefusal() : serveHomeAssets(context.req.raw, new URL(context.req.raw.url).pathname));
  // The products the wiki's selector offers (decision 0029: the product is chosen at the top left): one answer for the whole home.
  homeApp.get('/api/products', context => {
    const { actor } = context.env;
    const badQuery = queryRefusal(new URL(context.req.url));
    if (badQuery !== undefined) return badQuery;
    if (actor.kind === 'delegated' && !actor.grant.rights.actions.includes('read')) return delegatedRefusal();
    return Response.json({ products: productNames().filter(item => actor.kind === 'person' || allowsProduct(actor.grant.rights, item.folder)) });
  });
  homeApp.all('/products/:product', (context) => forwardToProduct(context.req.raw, context.env.actor));
  homeApp.all('/products/:product/*', (context) => forwardToProduct(context.req.raw, context.env.actor));
  homeApp.notFound((context) => {
    if (context.env.actor.kind === 'delegated') return delegatedRefusal();
    const url = new URL(context.req.raw.url);
    return notServedFor(context.req.raw, `this server serves a products home: the products are listed at ${new URL('/', url).href}, and each product's wiki answers under /products/<folder>/`);
  });
  let server: ReturnType<typeof Bun.serve>;
  const compressedAssets = new Map<string, Promise<Buffer>>();
  const bindTerminal = startupBegin('listener');
  let authorization: BrowserAuthorization | undefined;
  let tokens: DelegatedAccess | undefined;
  let access: ReturnType<typeof createHttpAccess>;
  try {
    options.startupPhase?.('browser-authorization');
    const authStore = await prepareBrowserAuthorization(serveHome);
    authorization = browserAuthorization(authStore, () => clock.now());
    tokens = delegatedAccess(authStore, () => clock.now());
    access = createHttpAccess({
      appFolder, authorization, delegated: tokens, daemonToken: process.env.MADARCH_DAEMON_TOKEN, publicOrigin: options.publicOrigin,
    });
    options.startupPhase?.('listener');
    server = Bun.serve({
      hostname: options.host ?? '127.0.0.1',
      port: options.port ?? 4180,
      ...(options.tls === undefined ? {} : { tls: options.tls }),
      fetch: async (request, listener) => {
        const response = await access.fetch(request, (authorized, actor) => {
          if (productHome !== undefined) return homeApp.fetch(authorized, { actor });
          if (actor.kind === 'delegated' && (product === undefined || !allowsProduct(actor.grant.rights, basename(product.folder)))) {
            return delegatedRefusal();
          }
          return handle.authenticated(authorized, actor);
        }, listener.requestIP(request)?.address);
        return await compressWikiResponse(request, response, compressedAssets);
      },
      // A wiki's change stream goes quiet for minutes; the idle default would
      // end it. 255 s between incoming frames, plus the stream's own 30 s
      // comments, keeps one long-lived request alive without polling.
      idleTimeout: 255,
    });
    bindTerminal('ok');
    warnInsecureNetworkListener(server.url, errorLog);
  } catch (error) {
    bindTerminal('error');
    await authorization?.close().catch(() => {});
    await knowledgeHost.close().catch(() => {});
    await graphs?.close().catch(() => {});
    await queryDatabase?.close().catch(() => {});
    await sources?.close().catch(() => {});
    throw error;
  }
  // The fill role, beside this one (madarch-8bdc.9): a child of the same binary that takes the fills pressed here from
  // each store's queue, at a lower scheduling priority so the process that answers pages never loses a core to it.
  const fillChild = options.fillProcess === false
    ? undefined
    : startFillRole({ home: serveHome, root: knowledgeHost.root, log: errorLog });
  return {
    hostname: server.url.hostname,
    port: server.url.port === '' ? (options.port ?? 4180) : Number(server.url.port),
    url: server.url.origin,
    routes() {
      if (productHome === undefined) return access.routes(handle.routes());
      refreshProducts();
      const mounted = homeApp.routes.map(({ method, path }) => ({ method, path }));
      for (const [name, entry] of productEntries) {
        const prefix = productWikiBase(name);
        for (const route of entry.handler.routes()) mounted.push({ method: route.method, path: prefix + route.path });
      }
      return access.routes(mounted);
    },
    prepareProblemCount: (productFolder, signal) => knowledgeHost.of(productFolder).prepareProblemCount(signal),
    async stop(): Promise<void> {
      await fillChild?.stop();
      server.stop(true);
      await handle.drain();
      let failure: unknown;
      try { await graphs?.close(); } catch (error) { failure ??= error; }
      try { await queryDatabase?.close(); } catch (error) { failure ??= error; }
      try { await sources?.close(); } catch (error) { failure ??= error; }
      try { await authorization?.close(); } catch (error) { failure ??= error; }
      try { await options.orchestrator?.stop(); } catch (error) { failure ??= error; }
      try { await knowledgeHost.close(); } catch (error) { failure ??= error; }
      if (obsTrace !== undefined) {
        closeTrace(obsTrace);
        // A stopping process exits as soon as its stop answers (`src/product-wiki/serve.ts`): what the run handed its
        // collector reaches it here, or the bound named in `flushTraceExport` gives it up.
        await flushTraceExport(obsTrace);
      }
      if (failure !== undefined) throw failure;
    },
  };
}

/**
 * How long a server's stop gives its fill role before killing it: a role giving its stores up stops a store's server in
 * about 200-300 ms here, and one inside a store's synchronous start cannot stop at all until that returns (measured: a
 * daemon's stop waited its whole two-second wait on one; `madarch init`'s case ran 5 857 ms in CI).
 */
const FILL_STOP_MS = 300;

/**
 * How long a fill role must have run before its exit stops counting as a fault: a role that lasted this long served a
 * healthy run, so the exit that follows it waits the shortest delay again.
 */
const FILL_HEALTHY_MS = 30_000;

/** The wait before a fill role's replacement: 1 s, 2 s, and 5 s for every exit in a row after that (madarch-47vw.7). */
const FILL_RESTART_MS = [1_000, 2_000, 5_000] as const;

/**
 * The child a server's fill role starts, as its supervision reads it: a test stands one in for a process, so the ladder,
 * the healthy-uptime reset and the stop's deadline are checked without waiting them (madarch-47vw.7).
 */
export interface FillRoleChild {
  readonly pid: number;
  readonly exited: Promise<unknown>;
  readonly exitCode: number | null;
  readonly signalCode: number | string | null;
  kill(signal?: NodeJS.Signals | number): void;
  requestStop?(): void;
  retainsAgentClaim?(): boolean;
  detach?(): void;
}

/**
 * The clock and timers a fill role's supervision reads: a test moves the moment and runs the waits itself, and the
 * production server reads the machine's own (madarch-47vw.7).
 */
export interface FillRoleTiming {
  readonly now: () => number;
  readonly schedule: (run: () => void, waitMs: number) => unknown;
  readonly cancel: (scheduled: unknown) => void;
}

/** The machine's clock and timers: what a serving process's supervision reads. */
const FILL_ROLE_CLOCK: FillRoleTiming = {
  now: () => Date.now(),
  schedule: (run, waitMs) => setTimeout(run, waitMs),
  cancel: (scheduled) => { clearTimeout(scheduled as ReturnType<typeof setTimeout>); },
};

/** What the supervision starts and says: a serving process passes its own binary, a test a stand-in process. */
export interface FillRoleSupervision {
  /** Starts one role and answers its child; a machine that cannot start it throws synchronously. */
  readonly start: () => FillRoleChild;
  /** Says an exit, a wait and a refused start on the server's error stream. */
  readonly log: (line: string) => void;
  /** The clock the ladder reads; the machine's own when it is left out. */
  readonly timing?: FillRoleTiming;
}

/** The role this server started and watches, and when it started: a role that ran long enough had a healthy run. */
interface FillRole {
  readonly child: FillRoleChild;
  readonly startedAt: number;
}

/**
 * Supervises one fill role for its whole life (madarch-47vw.7): an exit while the server still serves is said with its
 * code, its uptime and the wait before the next role, another role starts with the same command, isolation and priority
 * after 1 s, 2 s and 5 s for each exit in a row, a role that ran 30 s returns the ladder to 1 s, a start the machine
 * refuses is said and tried again on the same ladder, and `stop()` cancels the wait for a replacement and ends the role
 * it has, so an exit racing the stop starts nothing.
 *
 * Answers undefined when the role cannot be started at all: a machine that cannot start the binary still serves, and a
 * press then waits for a fill process a person starts.
 */
export function superviseFillRole(options: FillRoleSupervision): { stop: () => Promise<void> } | undefined {
  const timing = options.timing ?? FILL_ROLE_CLOCK;
  /** The role now running, so an exit of one a newer role replaced changes nothing. */
  let running: FillRole | undefined;
  /** How many exits in a row wait for a replacement: a healthy run sets it back to the shortest wait. */
  let ended = 0;
  /** The wait for the next role, while one is pending: `stop()` cancels it and nothing follows. */
  let pending: unknown;
  /** Whether this server is stopping: a role that ends then is the one the stop means to end. */
  let stopping = false;

  /** The wait before a replacement after a role that ran `ran` ms: the shortest after a healthy run. */
  const waitFor = (ran: number): number => {
    if (ran >= FILL_HEALTHY_MS) ended = 0;
    const wait = FILL_RESTART_MS[Math.min(ended, FILL_RESTART_MS.length - 1)]!;
    ended += 1;
    return wait;
  };

  /** Starts the role, and watches it: an exit while the server serves starts another in its place. */
  const start = (): void => {
    const role: FillRole = { child: options.start(), startedAt: timing.now() };
    running = role;
    const gone = (): void => { exited(role); };
    role.child.exited.then(gone, gone);
  };

  /** A role ended: says so, and unless this server is stopping, starts another after the wait its exit earned. */
  const exited = (role: FillRole): void => {
    if (running !== role) return;
    running = undefined;
    // The stop ends the role it means to and leaves no replacement behind, so the exit it raced is not news.
    if (stopping) return;
    const ran = timing.now() - role.startedAt;
    const wait = waitFor(ran);
    const how = role.child.exitCode !== null ? `with code ${String(role.child.exitCode)}` : role.child.signalCode !== null ? `on signal ${role.child.signalCode}` : 'without a code';
    options.log(`the fill role (pid ${String(role.child.pid)}) ended by itself ${how} after ${String(ran)} ms; another starts in ${String(wait)} ms`);
    startAfter(wait);
  };

  /** Waits `wait` ms, then starts a role; a start the machine refuses is said and tried again on the same ladder. */
  const startAfter = (wait: number): void => {
    pending = timing.schedule(() => {
      pending = undefined;
      if (stopping) return;
      try { start(); } catch (error) {
        const again = waitFor(0);
        options.log(`the fill role could not be started: ${error instanceof Error ? error.message : String(error)}; another try in ${String(again)} ms`);
        startAfter(again);
      }
    }, wait);
  };

  try { start(); } catch {
    // A machine that cannot start the binary still serves: a press then waits for a fill process a person starts.
    return undefined;
  }
  return {
    stop: async () => {
      // An exit racing this stop starts no replacement. The worker may keep a live agent claim until settlement.
      stopping = true;
      if (pending !== undefined) { timing.cancel(pending); pending = undefined; }
      const role = running;
      if (role === undefined) return;
      // The role is asked to stop and given a moment to give its stores up (madarch-8bdc.12), then killed: a role inside
      // a store's *start* (`initdb` and `pg_ctl start` are synchronous) cannot run its stop until that returns, and a
      // server's own stop may not wait on its child's work — measured: `madarch init`'s daemon stop took its whole two
      // seconds that way, and the stores a hard stop leaves are the server's own owners' to stop, as the tests' sweep
      // does for a run.
      try {
        if (role.child.requestStop === undefined) role.child.kill();
        else role.child.requestStop();
      } catch { /* already gone */ }
      const stopped = await Promise.race([role.child.exited.then(() => true, () => true), Bun.sleep(FILL_STOP_MS).then(() => false)]);
      if (stopped) return;
      if (role.child.retainsAgentClaim?.() === true) {
        role.child.detach?.();
        return;
      }
      try { role.child.kill('SIGKILL'); } catch { /* already gone */ }
    },
  };
}

/**
 * Starts the fill role as a child of this process (madarch-8bdc.9): `madarch --role fill --home <home>`, at nice 10, with
 * its output on this process's error stream. The worker handles a stop over IPC and keeps a live agent claim as it
 * drains. The persisted claim is how the replacement API follows the run.
 */
function startFillRole(options: { readonly home: string; readonly root: string; readonly log: (line: string) => void }): { stop: () => Promise<void> } | undefined {
  return superviseFillRole({
    log: options.log,
    start: () => {
      const { command, args } = selfCommand(['--role', 'fill', '--home', options.home]);
      // Its output would mix with the server's own on the same stream: the fill role's log lines are diagnostics of a child.
      let agentClaim = false;
      const child = withSpanSync('process.run', { 'process.command': command, 'process.args': args }, () => Bun.spawn([command, ...args], {
        stdin: 'ignore', stdout: 'ignore', stderr: 'inherit',
        ipc(message: unknown) {
          if (typeof message === 'object' && message !== null && 'agentClaim' in message) agentClaim = message.agentClaim === true;
        },
        env: startupChildEnv({ ...process.env, MADARCH_KNOWLEDGE_ROOT: options.root, MADARCH_FILL_PARENT: String(process.pid) }),
      }));
      try { setPriority(child.pid, 10); } catch { /* the platform refuses: the child runs at the priority it has */ }
      return {
        pid: child.pid, exited: child.exited,
        get exitCode() { return child.exitCode; },
        get signalCode() { return child.signalCode; },
        kill: (signal) => child.kill(signal),
        requestStop: () => child.send('shutdown-api'),
        retainsAgentClaim: () => agentClaim,
        detach: () => {
          child.unref();
          try { child.disconnect(); } catch { /* already disconnected */ }
        },
      };
    },
  });
}

export interface ServerHandler {
  routes(): readonly { method: string; path: string }[];
  (request: Request): Promise<Response>;
  authenticated(request: Request, actor: HttpActor): Promise<Response>;
  /** Waits for in-flight state requests before persistence closes. */
  drain(): Promise<void>;
}

/** The request handler used by Bun; exported so tests can drive HTTP requests with controlled async dependencies. */
export function createHandler(dependencies: {
  accessStore?: () => DelegatedAccess | undefined;
  authorization?: () => BrowserAuthorization | undefined;
  sources?: SourceStores;
  graphs?: Graphs;
  log: (line: string) => void;
  errorLog: (line: string) => void;
  /** The product's wiki routes and app files, when a product folder was given. */
  wiki?: WikiPart;
  appFolder?: string;
  /** The product's knowledge wiki (decision 0029): its status, pages, entities, source, fill and live stream. */
  knowledge?: KnowledgePart;
  /** Told of each request, so the wiki can prepare for a page a browser is opening. */
  opened?: (request: Request) => void;
  /** The run's trace this server writes its requests into, when it keeps one. */
  trace?: TraceRun | undefined;
  /** The environment the handler judges a request against; the process's own when it is left out (the fill's sign-in choice reads it). */
  env?: ServerOptions['env'];
}): ServerHandler {
  const { log, errorLog, wiki } = dependencies;
  // The model routes are put in the table only when a data folder was
  // given, so their handlers below can never be entered without the
  // sources and the graphs: the types stay asserted, the guard is the
  // route table above, and a product-only server holds neither.
  const sources = dependencies.sources as SourceStores;
  const graphs = dependencies.graphs as Graphs;

  /** What one route's answer tells the request's log line: the source it named, and a refusal's message. */
  interface RequestLog {
    actor?: HttpActor;
    source?: string;
    refusal?: string;
  }

  // Every way in is one Hono route on one app (hono over Bun's own server):
  // a new route is one more registration, nothing else. The framework owns
  // the matching, the method dispatch and the table of routes; this server
  // reads that table back only to name the routes it offers in a refusal and
  // to trace a request under its route.
  const app = new Hono<{ Bindings: RequestLog }>();

  /** Hand a route's own answer to the framework, keeping what its log line says beside it. */
  const reply = (context: Context<{ Bindings: RequestLog }>, handled: Handled): Response => {
    context.env.source = handled.source;
    context.env.refusal = handled.refusal;
    return handled.response;
  };
  /** One way in: the method (or methods) a path answers, and the handler that makes its answer. */
  const route = (
    method: string | string[], path: string, handle: (request: Request, grant?: string | null) => Handled | Promise<Handled>,
    emptyQuery = false, delegation?: { action: 'read'; kinds: 'all' },
  ): void => {
    const answer = async (context: Context<{ Bindings: RequestLog }>): Promise<Response> => {
      const { actor } = context.env;
      if (actor?.kind === 'delegated' && (delegation === undefined || !allowsOperation(actor.grant.rights, delegation))) {
        return operationResponse(failure('FORBIDDEN', 'The delegated grant does not allow this operation.'));
      }
      const invalid = emptyQuery ? queryRefusal(new URL(context.req.url)) : undefined;
      return invalid ?? reply(context, await handle(context.req.raw, actor?.kind === 'delegated' ? actor.grant.rights.product : undefined));
    };
    if (typeof method === 'string') app.on(method, path, answer);
    else app.on(method, path, answer);
  };

  // Hono answers a `HEAD` with the path's GET route and hands the handler the original `HEAD` method. A handler that
  // reads under GET and writes under every other method would then write on a check (`/api/reset`), and the event
  // stream would open a subscription and a timer no reader can end (`/api/events`). None of these routes answers HEAD:
  // it gets the 405 the hand-written table gave, with the same `allow`. The home's pages and the app's files still
  // answer HEAD, because no route is registered for them (see `notFound` below).
  app.use('*', async (context, next) => {
    if (context.req.method !== 'HEAD') return next();
    if (context.env.actor?.kind === 'delegated') return operationResponse(failure('FORBIDDEN', 'The delegated grant does not allow this resource.'));
    const onPath = registered().filter((each) => each.path === context.req.path);
    if (onPath.length === 0) return next();
    const offered = onPath.map((each) => each.method).join(', ');
    return reply(context, refused(405, { message: `"HEAD" is not offered on "${onPath[0]!.path}": use ${offered}` }, { allow: offered }));
  });

  // A store commits history before applying its graph report. A view reads
  // both, so allow model stores, rename claims and views one state operation
  // at a time; no view can pair a new history snapshot with an old graph.
  let stateTail: Promise<void> = Promise.resolve();
  async function serializeState<T>(operation: () => Promise<T>): Promise<T> {
    const previous = stateTail;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    stateTail = previous.then(() => gate);
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  // The model routes are the server's own; the wiki's answer beside them,
  // both kept apart by what the server was given.
  //
  if (sources !== undefined) {
    route('POST', '/models', (request) => serializeState(() => storeModel(request)), true);
    route('POST', '/views', (request) => serializeState(() => answerView(request)), true);
    route('POST', '/sources', (request) => serializeState(() => claimRename(request)), true);
    route('GET', '/sources', () => listSources(), true);
  }
  if (wiki !== undefined) {
    const productRead = { action: 'read', kinds: 'all' } as const;
    route('GET', '/api/events', (request) => wiki.events(request), true, productRead);
    const knowledge = dependencies.knowledge;
    if (knowledge !== undefined) {
      if (knowledge.operations !== undefined) {
        const scope = knowledge.operations;
        mountOperations(app, scope, error => errorLog(String(error)), undefined, ({ actor }) => {
          const authorization = dependencies.authorization?.();
          const ownerId = actor?.kind === 'delegated' ? actor.grant.ownerId : actor?.ownerId;
          const authorScope = authorization === undefined || ownerId === undefined ? scope : {
            ...scope, withOwnerName: <T>(use: (name: InstallationOwnerName) => Promise<T>) => authorization.withOwnerName(ownerId, use),
          };
          if (actor?.kind === 'delegated') return { ...authorScope, delegated: actor.grant };
          const store = dependencies.accessStore?.();
          if (actor?.kind !== 'person' || store === undefined || scope.product === undefined) return authorScope;
          return { ...authorScope, access: { store, owner: actor.ownerId, product: basename(scope.product.folder) } };
        }, ({ actor }) => actor?.kind !== 'delegated');
      }
      route('GET', API.product, (request) => knowledge.identity(request), false, productRead);
      route('GET', '/graphql/schema', (request) => knowledge.graphqlSchema(request), false, productRead);
      route('POST', '/graphql', (request, grant) => knowledge.graphql(request, grant), false, productRead);
      route('GET', '/render/diagram', (request) => knowledge.diagram(request), false, productRead);
      route('GET', API.status, (request) => knowledge.status(request));
      route('GET', API.kindUsage, (request) => knowledge.kindUsage(request));
      route('GET', API.sources, (request) => knowledge.sources(request), false, productRead);
      route('GET', API.source, (request) => knowledge.source(request), false, productRead);
      route('GET', API.run, (request) => knowledge.run(request));
      route('GET', API.products, (request, grant) => knowledge.products(request, grant), false, productRead);
      route('GET', API.problems, (request) => knowledge.problems(request));
      route('GET', API.logs, (request) => knowledge.logs(request));
      route('GET', API.agents, (request) => knowledge.agents(request));
      route('POST', API.agent, (request) => knowledge.chooseAgent(request));
      route(['GET', 'POST'], API.settings, (request) => knowledge.settings(request));
      route('POST', API.problemDismiss, (request) => knowledge.problemDismiss(request));
      route('POST', API.problemTask, (request) => knowledge.problemTask(request));
      route('GET', API.journal, (request) => knowledge.journal(request));
      route('GET', API.refreshPlan, (request) => knowledge.refreshPlan(request));
      route(['GET', 'POST'], API.reset, (request) => knowledge.reset(request));
      route(['GET', 'POST'], API.productSettings, (request) => knowledge.productSettings(request));
      route('GET', API.agentChoices, (request) => knowledge.agentChoices(request));
      route('POST', API.modelRole, (request) => knowledge.modelRole(request));
      route(['GET', 'POST'], API.graphVerdicts, (request) => knowledge.graphVerdicts(request));
      route('POST', API.startFresh, (request) => knowledge.startFresh(request));
    }
  }

  /**
   * The routes the app offers, in the order they were registered: the framework's own read-back of its table, without
   * the `ALL` entries a `use(...)` registers, which carry no route of their own.
   */
  const registered = (): { method: string; path: string }[] => app.routes
    .filter((held) => held.method !== 'ALL')
    .map((held) => ({ method: held.method, path: held.path }));

  // A path the app has no route for, or a method a path does not offer: a
  // read first finds the static app files, then the named refusal.
  app.notFound((context) => {
    if (context.env.actor?.kind === 'delegated') return operationResponse(failure('FORBIDDEN', 'The delegated grant does not allow this resource.'));
    const request = context.req.raw;
    // The framework matches the path with its percent escapes read (Hono's own `getPath`), so the refusal reads the
    // path in that same form: a route and the 405/404 beside it judge one path, never two spellings of one.
    const pathname = context.req.path;
    const onPath = registered().filter((each) => each.path === pathname);
    if (onPath.length > 0) {
      const offered = onPath.map((each) => each.method).join(', ');
      return reply(context, refused(405, { message: `"${request.method}" is not offered on "${onPath[0]!.path}": use ${offered}` }, { allow: offered }));
    }
    // Static serving and the SPA fallback answer GET and HEAD only:
    // any other method is a named 405, never an index.html answer.
    const readable = request.method === 'GET' || request.method === 'HEAD';
    const served = readable && (wiki === undefined || !pathname.startsWith('/api/')) ? wiki?.app(pathname) : undefined;
    if (served !== undefined) return reply(context, served);
    if (!readable && wiki !== undefined && !pathname.startsWith('/api/')) {
      const message = `"${request.method}" is not answered outside the API paths: static serving and the app's pages take GET and HEAD only`;
      return reply(context, { response: json(405, { error: { message } }, { allow: 'GET, HEAD' }), refusal: message });
    }
    const offered = registered().map((each) => `${each.method} ${each.path}`).join(', ');
    // The wiki's reader reads the refusal's message from the body's
    // top level (see `wikiRefused`), so the wiki mode's refusals are
    // built with it too; the model mode's refusals keep their own
    // shape, exactly as they were.
    return wiki !== undefined
      ? reply(context, wikiRefused(404, { message: `no such path "${pathname}": the server offers ${offered}` }))
      : reply(context, refused(404, { message: `no such path "${pathname}": the server offers ${offered}` }));
  });

  // A route that throws is the server failing: the answer is made by the
  // request's own frame below, which logs its cause and says it failed
  // without leaking a stack.
  app.onError((error) => { throw error; });

  function json(status: number, body: unknown, headers?: Record<string, string>): Response {
    return Response.json(body, { status, headers });
  }

  /** A refusal: the error body, the log-safe message kept for the log line — the log form never reaches the client. */
  function refused(status: number, error: Refusal, headers?: Record<string, string>): Handled {
    const { logMessage, ...clientError } = error;
    return { response: json(status, { error: clientError }, headers), refusal: logMessage ?? error.message };
  }

  /** Several collected problems joined into one refusal: the field named when they share one, what is accepted when one answer covers them. */
  function joinedRefusal(status: number, problems: Refusal[]): Handled {
    const error: Refusal = { message: problems.map((problem) => problem.message).join('; ') };
    const fields = new Set(problems.map((problem) => problem.field).filter((field) => field !== undefined));
    const accepteds = new Set(problems.map((problem) => problem.accepted).filter((accepted) => accepted !== undefined));
    if (fields.size === 1) error.field = [...fields][0];
    if (accepteds.size === 1) error.accepted = [...accepteds][0];
    return refused(status, { ...error, logMessage: problems.map((problem) => problem.logMessage ?? problem.message).join('; ') });
  }

  /** The parsed JSON body, or the refusal that replaces it: past the size limit, or not JSON at all. */
  async function jsonBody(request: Request): Promise<{ body?: unknown; bad?: Handled }> {
    const declaredLength = request.headers.get('content-length');
    if (declaredLength !== null && Number(declaredLength) > MAX_BODY_BYTES) {
      return { bad: refused(413, { message: `the body is ${declaredLength} bytes by its own content-length, past the ${MAX_BODY_BYTES}-byte (50 MB) limit` }) };
    }
    const text = await request.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
      return { bad: refused(413, { message: `the body is ${Buffer.byteLength(text)} bytes, past the ${MAX_BODY_BYTES}-byte (50 MB) limit` }) };
    }
    try {
      const body: unknown = JSON.parse(text);
      const authorship = suppliedAuthorship(body);
      if (authorship !== undefined) return { bad: { response: invalidRequest('/' + authorship, 'The server derives authorship from the credential.') } };
      return { body };
    } catch (error) {
      return { bad: refused(400, { message: `the body is not valid JSON: ${(error as Error).message}` }) };
    }
  }

  async function storeModel(request: Request): Promise<Handled> {
    const { body, bad } = await jsonBody(request);
    if (bad !== undefined) return bad;
    const protocol = protocolProblem(body);
    if (protocol !== undefined) return protocol;
    const { sent, problems } = parseStoreRequest(body);
    if (sent === undefined) {
      return { ...joinedRefusal(400, problems), source: namedSourceOf(body) };
    }

    // The old name of a renamed source never grows a second source: the
    // refusal explains the rename and names the name to send under.
    const renamedTo = sources.retiredHead(sent.source);
    if (renamedTo !== undefined) {
      return {
        ...refused(409, {
          field: 'source',
          message: `the source ${JSON.stringify(sent.source)} was renamed to ${JSON.stringify(renamedTo.source)} (id ${JSON.stringify(renamedTo.id)}): the old name holds no source of its own; send under the new name`,
        }),
        source: sent.source,
      };
    }

    let stored: SourceStoreResult;
    try {
      stored = await sources.store({
        source: sent.source,
        commit: sent.commit,
        committedAt: sent.committedAtMs,
        model: sent.model,
      });
    } catch (error) {
      // The store's history may already hold the commit — the sidecar
      // write is what failed — so a built engine may now sit behind the
      // history, and the retry this caller will make reports no rows
      // (already stored) that could bring it back in step. Drop the
      // built engines of the graphs listing the source: the next use
      // rebuilds them from the history through the clash check, never
      // from an older model (the precedent of `Graphs.applyStore` for a
      // multi-source graph).
      await graphs.dropBuilt(sent.source);
      throw error;
    }
    const { result, wasNew } = stored;
    if (result.errors.length > 0) {
      // The history refused (a commit already stored under another model
      // or time); its error names the commit and the source already.
      return { ...refused(409, { message: result.errors[0]!.message }), source: sent.source };
    }
    await graphs.applyStore(sent.source, result);
    if (wasNew) {
      return { response: json(201, { stored: true, source: sent.source, commit: sent.commit }), source: sent.source };
    }
    return { response: json(200, { stored: false, reason: 'already stored', source: sent.source, commit: sent.commit }), source: sent.source };
  }

  /**
   * Everything wrong with a sent store request, and, when nothing is
   * wrong, the request as the store takes it. Every field is checked;
   * none of them stops the rest from being checked too.
   */
  function protocolProblem(body: unknown): Handled | undefined {
    const value = typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).protocol
      : undefined;
    if (value === 1) return undefined;
    if (value === undefined) {
      return refused(400, { field: 'protocol', message: '"protocol" is required: the protocol version the request uses' });
    }
    return refused(400, {
      field: 'protocol',
      accepted: PROTOCOL_ACCEPTED,
      message: `"protocol" ${JSON.stringify(value)} is not supported: accepted protocol versions are ${PROTOCOL_ACCEPTED}`,
    });
  }

  function parseStoreRequest(body: unknown): { sent?: SentStore; problems: Refusal[] } {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { problems: [{ message: 'the body must be a JSON object naming source, commit, committedAt and model' }] };
    }
    const problems: Refusal[] = [];
    for (const key of Object.keys(body).sort(byCodePoint)) {
      if (key !== 'protocol' && key !== 'source' && key !== 'commit' && key !== 'committedAt' && key !== 'model') {
        problems.push({ field: key, message: `"${key}" is not a field the server takes: accepted fields are protocol, source, commit, committedAt, model` });
      }
    }

    let source: string | undefined;
    if (!('source' in body) || body.source === undefined) {
      problems.push({ field: 'source', message: `"source" is required: the name of the source the model belongs to, like "github.com/acme/shop"` });
    } else {
      const problem = sourceNameProblem(body.source);
      if (problem !== undefined) problems.push({ field: 'source', message: problem });
      if (typeof body.source === 'string') source = body.source;
    }

    let commit: string | undefined;
    if (!('commit' in body) || body.commit === undefined) {
      problems.push({ field: 'commit', message: `"commit" is required: the id of the commit the model was read at` });
    } else if (typeof body.commit !== 'string' || body.commit.length === 0) {
      problems.push({ field: 'commit', message: `"commit" must be a non-empty string naming the commit the model was read at, but is ${JSON.stringify(body.commit)}` });
    } else {
      commit = body.commit;
    }

    let committedAtMs: number | undefined;
    if (!('committedAt' in body) || body.committedAt === undefined) {
      problems.push({ field: 'committedAt', message: `"committedAt" is required: the time the commit was made`, accepted: ISO_ACCEPTED });
    } else if (typeof body.committedAt !== 'string') {
      problems.push({
        field: 'committedAt',
        message: `"committedAt" must be a string holding an ISO 8601 time with an offset, but is ${JSON.stringify(body.committedAt)}`,
        accepted: ISO_ACCEPTED,
      });
    } else {
      const ms = parseIsoWithOffset(body.committedAt);
      if (ms === undefined) {
        problems.push({ field: 'committedAt', message: `"committedAt" ${JSON.stringify(body.committedAt)} is not an ISO 8601 time with an offset`, accepted: ISO_ACCEPTED });
      } else {
        committedAtMs = ms;
      }
    }

    let model: CompiledModel | undefined;
    if (!('model' in body) || body.model === undefined) {
      problems.push({ field: 'model', message: `"model" is required: the compiled model to store` });
    } else {
      const candidate: unknown = body.model;
      if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
        // The value itself is model content: the refusal names the field
        // and the JSON type the field arrived as, never the value.
        const type = candidate === null ? 'null' : Array.isArray(candidate) ? 'array' : typeof candidate;
        problems.push({ field: 'model', message: `"model" must be the compiled model as a JSON object, but is of type ${type}` });
      } else if (!Value.Check(CompiledModelSchema, candidate)) {
        const details = schemaProblems(Value.Errors(CompiledModelSchema, candidate), candidate);
        const detailText = details.map((detail) => (detail.path === '' ? detail.message : `${detail.path}: ${detail.message}`)).join('; ');
        // The log line carries the field paths only: the model's own
        // values stay in the answer to the client, never in the log.
        problems.push({
          field: 'model',
          message: `"model" does not match the compiled model's schema: ${detailText}`,
          logMessage: `"model" does not match the compiled model's schema: ${details.map((detail) => (detail.path === '' ? detail.message : detail.path)).join('; ')}`,
        });
      } else {
        model = candidate;
      }
    }

    if (problems.length > 0 || source === undefined || commit === undefined || committedAtMs === undefined || model === undefined) {
      return { problems };
    }
    return { sent: { source, commit, committedAtMs, model }, problems: [] };
  }

  /**
   * A rename claim: the new name is bound to the id the source already
   * has, the history and its sidecar move to the new name, and the old
   * name is retired — never a source of its own again. A repeat claim of
   * the name the source already holds answers as already answered, and
   * one of its own former names renames it back.
   */
  async function claimRename(request: Request): Promise<Handled> {
    const { body, bad } = await jsonBody(request);
    if (bad !== undefined) return bad;
    const protocol = protocolProblem(body);
    if (protocol !== undefined) return protocol;
    const { claim, problems } = parseClaimRequest(body);
    if (claim === undefined) {
      return { ...joinedRefusal(400, problems), source: namedSourceOf(body) };
    }

    const heads = sources.heads();
    const claimed = heads.find((head) => head.id === claim.id);
    if (claimed === undefined) {
      const held = heads.length === 0
        ? 'the server holds no source yet'
        : `the server holds ${heads.map((head) => `"${head.source}" with id "${head.id}"`).join(', ')}`;
      return {
        ...refused(404, {
          field: 'id',
          message: `no source has the id ${JSON.stringify(claim.id)}: ${held}; GET /sources lists every source with its id`,
        }),
      };
    }
    if (claimed.source === claim.source) {
      await sources.rename(claim.id, claim.source);
      await graphs.remove(claim.source);
      return { response: json(200, { renamed: false, reason: 'already the name', source: claim.source, id: claim.id }), source: claim.source };
    }
    const holder = heads.find((head) => head.source === claim.source);
    if (holder !== undefined) {
      return {
        ...refused(409, {
          field: 'source',
          message: `the claim renames ${JSON.stringify(claimed.source)} (id ${JSON.stringify(claim.id)}) to ${JSON.stringify(claim.source)}, but that name is already the name of the source with id ${JSON.stringify(holder.id)}: a claim names a name no other source holds`,
        }),
        source: claim.source,
      };
    }
    const retiredHolder = sources.retiredHead(claim.source);
    if (retiredHolder !== undefined && retiredHolder.id !== claim.id) {
      return {
        ...refused(409, {
          field: 'source',
          message: `the claim renames ${JSON.stringify(claimed.source)} (id ${JSON.stringify(claim.id)}) to ${JSON.stringify(claim.source)}, but that name was renamed away from the source with id ${JSON.stringify(retiredHolder.id)} to ${JSON.stringify(retiredHolder.source)}: a claim names a name no other source holds`,
        }),
        source: claim.source,
      };
    }

    try {
      await sources.rename(claim.id, claim.source);
    } finally {
      const current = sources.heads().find((head) => head.id === claim.id);
      if (current?.source === claim.source) await graphs.remove(claimed.source);
    }
    return { response: json(200, { renamed: true, source: claim.source, formerSource: claimed.source, id: claim.id }), source: claim.source };
  }

  /**
   * Everything wrong with a rename claim, and, when nothing is wrong,
   * the claim as the rename takes it. Every field is checked; none of
   * them stops the rest from being checked too.
   */
  function parseClaimRequest(body: unknown): { claim?: ClaimedRename; problems: Refusal[] } {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { problems: [{ message: 'the body must be a JSON object naming id and source' }] };
    }
    const problems: Refusal[] = [];
    for (const key of Object.keys(body).sort(byCodePoint)) {
      if (key !== 'protocol' && key !== 'id' && key !== 'source') {
        problems.push({ field: key, message: `"${key}" is not a field the server takes: accepted fields are protocol, id, source` });
      }
    }

    let id: string | undefined;
    if (!('id' in body) || body.id === undefined) {
      problems.push({ field: 'id', message: `"id" is required: the id the server assigned the source on its first send` });
    } else if (typeof body.id !== 'string' || body.id.length === 0) {
      problems.push({ field: 'id', message: `"id" must be a non-empty string naming the source's id, but is ${JSON.stringify(body.id)}` });
    } else {
      id = body.id;
    }

    let source: string | undefined;
    if (!('source' in body) || body.source === undefined) {
      problems.push({ field: 'source', message: `"source" is required: the source's new name, like "github.com/acme/shop"` });
    } else {
      const problem = sourceNameProblem(body.source);
      if (problem !== undefined) problems.push({ field: 'source', message: problem });
      if (typeof body.source === 'string') source = body.source;
    }

    if (problems.length > 0 || id === undefined || source === undefined) {
      return { problems };
    }
    return { claim: { id, source }, problems: [] };
  }

  /**
   * A view request: answered from the source's graph's query engine and
   * the source's compiled model (the history's latest read of it), at the
   * current time and the first state — the engine's own defaults, which
   * reduce to the history's own times, so no clock moment of the server's
   * own leaks into the text. A request that cannot be answered is
   * explained, never answered with an empty diagram.
   */
  async function answerView(request: Request): Promise<Handled> {
    const { body, bad } = await jsonBody(request);
    if (bad !== undefined) return bad;
    const protocol = protocolProblem(body);
    if (protocol !== undefined) return protocol;
    const { asked, problems } = parseViewRequest(body);
    if (asked === undefined) {
      return { ...joinedRefusal(400, problems), source: namedSourceOf(body) };
    }

    const heads = sources.heads();
    if (!heads.some((head) => head.source === asked.source)) {
      const renamedTo = sources.retiredHead(asked.source);
      if (renamedTo !== undefined) {
        return {
          ...refused(404, {
            field: 'source',
            message: `the source ${JSON.stringify(asked.source)} was renamed to ${JSON.stringify(renamedTo.source)} (id ${JSON.stringify(renamedTo.id)}): ask under the new name`,
          }),
          source: asked.source,
        };
      }
      const held = heads.map((head) => head.source);
      const holds = held.length === 0 ? 'the server holds no source yet' : `the server holds ${held.join(', ')}`;
      return {
        ...refused(404, {
          field: 'source',
          message: `no model has been sent for the source ${JSON.stringify(asked.source)}: ${holds}; send one with: ${SEND_COMMAND}`,
        }),
        source: asked.source,
      };
    }

    const read = await sources.historyOf(asked.source).read({ source: asked.source });
    if (read.model === undefined || read.errors.length > 0) {
      const why = read.errors.map((error) => error.message).join('; ');
      // The failure of the server itself is logged at error level with
      // its cause; the answer says what failed without a stack.
      const message = `the model of the source ${JSON.stringify(asked.source)} could not be read from its history: ${why || 'nothing was read'}`;
      errorLog(message);
      return {
        ...refused(500, { message }),
        source: asked.source,
      };
    }
    // A source-filtered read returns that source's own compiled model,
    // byte for byte what its store was given (the history's lossless rule).
    const model = read.model as CompiledModel;
    const engine = await graphs.graphForSource(asked.source).engine();
    const one: OneViewRequest = asked.element === undefined ? { depth: asked.depth } : { element: asked.element, depth: asked.depth };

    if (asked.format === 'mermaid') {
      const rendered = await renderAsyncOneViewMermaid(engine, model, one);
      if (rendered.page === undefined) return { ...renderRefusal(asked, rendered.errors), source: asked.source };
      return { response: new Response(rendered.page, { headers: { 'content-type': 'text/markdown; charset=utf-8' } }), source: asked.source };
    }
    const rendered = await renderAsyncOneViewLikeC4(engine, model, one);
    if (rendered.workspace === undefined) return { ...renderRefusal(asked, rendered.errors), source: asked.source };
    // A relation LikeC4 cannot draw (of an element to itself or its own
    // descendant) is named in one comment line at the top of the answer,
    // before the workspace text, in code point order of relation id, so
    // nothing the model holds is dropped silently and the text still
    // validates on its own; no model content goes to the log.
    const notDrawn = [...(rendered.notDrawn ?? [])].sort((a, b) => byCodePoint(a.relationId, b.relationId));
    const text = notDrawn.length === 0
      ? rendered.workspace
      : `${notDrawn.map((relation) => `// not drawn: ${relation.message}`).join('\n')}\n${rendered.workspace}`;
    return { response: new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } }), source: asked.source };
  }

  /**
   * A view the renderer could not render: an element the source's model
   * does not hold now is a 404 naming the element and the source (the
   * explains requirement); every other renderer error is passed on with
   * its messages, never swallowed.
   */
  function renderRefusal(asked: AskedView, errors: OneViewError[]): Handled {
    if (asked.element !== undefined && errors.some((error) => error.query?.id === asked.element)) {
      return refused(404, {
        field: 'element',
        message: `the element ${JSON.stringify(asked.element)} does not exist in the source ${JSON.stringify(asked.source)} now`,
      });
    }
    // A renderer failure that is not the asked element's own (that one
    // is a 404 above) is the server failing: logged at error level.
    const message = errors.map((error) => error.message).join('; ');
    errorLog(message);
    return refused(500, { message });
  }

  /**
   * Everything wrong with a view request, and, when nothing is wrong, the
   * request as the answer takes it. Every field is checked; none of them
   * stops the rest from being checked too.
   */
  function parseViewRequest(body: unknown): { asked?: AskedView; problems: Refusal[] } {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { problems: [{ message: 'the body must be a JSON object naming source and format, with element and depth beside them when they are wanted' }] };
    }
    const problems: Refusal[] = [];
    for (const key of Object.keys(body).sort(byCodePoint)) {
      if (key !== 'protocol' && key !== 'source' && key !== 'element' && key !== 'depth' && key !== 'format') {
        problems.push({ field: key, message: `"${key}" is not a field the server takes: accepted fields are protocol, source, element, depth, format` });
      }
    }

    let source: string | undefined;
    if (!('source' in body) || body.source === undefined) {
      problems.push({ field: 'source', message: '"source" is required: the name of the source the view is asked of, like "github.com/acme/shop"' });
    } else {
      const problem = sourceNameProblem(body.source);
      if (problem !== undefined) problems.push({ field: 'source', message: problem });
      if (typeof body.source === 'string') source = body.source;
    }

    let element: string | undefined;
    if ('element' in body && body.element !== undefined) {
      if (typeof body.element === 'string' && body.element.length > 0) {
        element = body.element;
      } else {
        problems.push({ field: 'element', message: `"element" must be a string naming an element of the source's model, or left out for the landscape, but is ${JSON.stringify(body.element)}` });
      }
    }

    let depth = 1;
    if ('depth' in body && body.depth !== undefined) {
      const value: unknown = body.depth;
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
        depth = value;
      } else {
        problems.push({
          field: 'depth',
          message: typeof value === 'number' && Number.isInteger(value)
            ? `"depth" ${value} is below 1: the depth is ${DEPTH_ACCEPTED}`
            : `"depth" ${JSON.stringify(value)} is not ${DEPTH_ACCEPTED}`,
          accepted: DEPTH_ACCEPTED,
        });
      }
    }

    let format: AskedView['format'] | undefined;
    if (!('format' in body) || body.format === undefined) {
      problems.push({ field: 'format', message: '"format" is required: the format the view is rendered as', accepted: FORMAT_ACCEPTED });
    } else if (body.format === 'mermaid' || body.format === 'likec4') {
      format = body.format;
    } else {
      problems.push({ field: 'format', message: `"format" ${JSON.stringify(body.format)} is not a format the server renders`, accepted: FORMAT_ACCEPTED });
    }

    if (problems.length > 0 || source === undefined || format === undefined) {
      return { problems };
    }
    return { asked: { source, element, depth, format }, problems: [] };
  }

  function listSources(): Handled {
    const list = sources.heads().map((head) => ({
      source: head.source,
      id: head.id,
      commit: head.commit,
      committedAt: new Date(head.committedAt).toISOString(),
      storedAt: new Date(head.storedAt).toISOString(),
    }));
    return { response: json(200, list) };
  }

  const handle = async (request: Request, actor?: HttpActor): Promise<Response> => {
    const pathname = new URL(request.url).pathname;
    const requestId = crypto.randomUUID();
    const started = performance.now();
    const record = (message: string, fields: Record<string, unknown>, warning = false): void => {
      (warning ? errorLog : log)(JSON.stringify({ message, ...fields }));
      if (warning) logEvent.warn(message, fields);
      else logEvent.info(message, fields);
    };
    const stage = watchRequest(
      { requestId, httpMethod: request.method, httpPath: pathname },
      (report) => record('http.request.slow', { ...report }, true),
      { afterMs: watchdogBound(dependencies.env ?? process.env) },
    );
    const begin = (): void => { record('http.request.start', { requestId, httpMethod: request.method, httpPath: pathname }); };
    const finish = (answered: Response): Response => {
      stage.done();
      record('http.request.end', { requestId, httpMethod: request.method, httpPath: pathname, status: answered.status, durationMs: Math.round(performance.now() - started) });
      return answered;
    };
    return await requestStage.run(stage, async () => {
      try {
        if (dependencies.trace === undefined) {
          begin();
          return finish(await handleUnspanned(request, actor));
        }
        return await runInTrace(dependencies.trace, async () => {
          begin();
          return finish(await withSpan('http.request', {
            'http.request.method': request.method,
            'http.request_id': requestId,
            'http.route': routeNameOf(pathname),
            'url.path': pathname,
            'http.method': request.method,
            'http.path': pathname,
          }, async (span) => {
            const answered = await handleUnspanned(request, actor);
            span.setAttribute('http.response.status_code', answered.status);
            span.setAttribute('http.status', answered.status);
            return answered;
          }));
        });
      } catch (error) {
        stage.done();
        record('http.request.end', { requestId, httpMethod: request.method, httpPath: pathname, status: 500, durationMs: Math.round(performance.now() - started) });
        logEvent.error('http.request.failed', { requestId, httpMethod: request.method, httpPath: pathname }, error);
        throw error;
      }
    });
  };
  /** The name a path is traced under: the registered route's own path, else the page family it belongs to. */
  const routeNameOf = (pathname: string): string => {
    const held = registered().find((each) => each.path === pathname);
    if (held !== undefined) return held.path;
    if (pathname.startsWith('/products/')) return '/products/:product/*';
    if (pathname.startsWith('/e/')) return '/e/:kind/:id';
    if (pathname.startsWith('/p/')) return '/p/:template';
    return pathname;
  };
  const handleUnspanned = async (request: Request, actor?: HttpActor): Promise<Response> => {
    const started = performance.now();
    const pathname = new URL(request.url).pathname;
    if (actor?.kind !== 'delegated') dependencies.opened?.(request);
    // The app writes what its log line says beside the answer into this
    // request's own env, so two requests in flight never read each other's.
    const meta: RequestLog = { actor };
    let response: Response;
    try {
      response = await app.fetch(request, meta);
    } catch (error) {
      const cause = error instanceof Error ? (error.stack ?? error.message) : String(error);
      errorLog(`the server failed to handle ${request.method} ${pathname}: ${cause}`);
      response = json(500, { error: { message: 'the request failed inside the server' } });
    }
    const ms = Math.max(0, Math.round(performance.now() - started));
    const named = meta.source === undefined ? '' : ` source=${JSON.stringify(meta.source)}`;
    const why = meta.refusal === undefined ? '' : `: ${meta.refusal}`;
    log(`${request.method} ${pathname} ${response.status}${named} ${ms}ms${why}`);
    const headers = new Headers(response.headers);
    headers.set('protocol', String(PROTOCOL_VERSION));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

  return Object.assign((request: Request) => handle(request), { authenticated: handle, routes: registered, drain: async () => { await stateTail; } });
}

/** The escape itself: the readable forms for the line breaks and the tab, `\uXXXX` for every other control character. */
function escapeControlCharacters(line: string): string {
  return line.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, (ch) => {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

/** The source a request body named, when it named one — even one arriving beside other broken fields. */
function namedSourceOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !('source' in body)) return undefined;
  const candidate: unknown = body.source;
  return typeof candidate === 'string' ? candidate : undefined;
}

/**
 * The ISO 8601 times the server accepts, as UTC epoch milliseconds, or
 * `undefined` for anything else: a date, a time without its offset, a
 * month that does not exist. The parts are checked by hand rather than
 * handed to `Date.parse`, which accepts far more than ISO 8601 (and
 * rolls out-of-range parts over silently).
 */
function parseIsoWithOffset(text: string): number | undefined {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/);
  if (match === null) return undefined;
  const year = match[1]!;
  const month = match[2]!;
  const day = match[3]!;
  const hour = match[4]!;
  const minute = match[5]!;
  const second = match[6]!;
  const fraction = match[7];
  const offset = match[8]!;
  if (Number(month) < 1 || Number(month) > 12) return undefined;
  if (Number(day) < 1 || Number(day) > daysInMonth(Number(year), Number(month))) return undefined;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return undefined;
  let offsetMinutes = 0;
  if (offset !== 'Z') {
    const hours = Number(offset.slice(1, 3));
    const minutes = Number(offset.slice(4, 6));
    if (hours > 23 || minutes > 59) return undefined;
    offsetMinutes = (hours * 60 + minutes) * (offset[0] === '-' ? -1 : 1);
  }
  const fractionMs = fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000);
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), fractionMs) - offsetMinutes * 60_000;
}

/** The number of days in a month, leap years included (`Date.UTC(y, m, 0)` lands on the month's last day). */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** One path that does not match the compiled model's schema, named the way the refusals name paths. */
interface SchemaDetail {
  path: string;
  message: string;
}

/**
 * TypeBox's raw errors turned into one clear detail per actual problem —
 * the same reading `src/model/load.ts` does for file errors, kept to the
 * schema's own shapes here: an unknown field named at its own path once
 * (not twice), a missing field named at the field's own path, a literal
 * or a union of literals answered with everything it could have been,
 * and every other complaint kept only where nothing clearer replaces it.
 */
function schemaProblems(
  raw: Iterable<{ keyword: string; instancePath: string; params: Record<string, unknown>; message: string }>,
  root: unknown,
): SchemaDetail[] {
  const byPath = new Map<string, string>();
  const constGroups = new Map<string, unknown[]>();
  const deferred: { path: string; message: string }[] = [];

  for (const error of raw) {
    if (error.keyword === 'const') {
      const group = constGroups.get(error.instancePath);
      if (group === undefined) constGroups.set(error.instancePath, [error.params.allowedValue]);
      else group.push(error.params.allowedValue);
    } else if (error.keyword === 'boolean') {
      continue; // the unknown-field error at the same shape is clearer
    } else if (error.keyword === 'additionalProperties') {
      const names = Array.isArray(error.params.additionalProperties) ? error.params.additionalProperties : [];
      for (const name of names) byPath.set(`${error.instancePath}/${String(name)}`, `unknown field "${String(name)}"`);
    } else if (error.keyword === 'required') {
      const names = Array.isArray(error.params.requiredProperties) ? error.params.requiredProperties : [];
      for (const name of names) byPath.set(`${error.instancePath}/${String(name)}`, `missing required field "${String(name)}"`);
    } else {
      deferred.push({ path: error.instancePath, message: error.message });
    }
  }
  for (const { path, message } of deferred) {
    if (!constGroups.has(path) && !byPath.has(path)) byPath.set(path, message);
  }
  for (const [path, allowed] of constGroups) {
    const segments = path.split('/').filter((segment) => segment.length > 0);
    const field = segments[segments.length - 1] ?? path;
    byPath.set(path, `${JSON.stringify(valueAtPointer(root, path))} is not a known "${field}": expected one of ${allowed.map((each) => JSON.stringify(each)).join(', ')}`);
  }
  return [...byPath].map(([path, message]) => ({ path, message })).sort((a, b) => byCodePoint(a.path, b.path));
}

/** Reads the value a JSON pointer names, for saying what was actually there. */
function valueAtPointer(root: unknown, pointer: string): unknown {
  let current = root;
  for (const segment of pointer.split('/')) {
    if (segment.length === 0) continue;
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

