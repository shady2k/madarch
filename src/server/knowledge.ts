/**
 * The knowledge wiki's routes (decision 0029) over one product: its status, a
 * page, a kind's entities, a source file, the fill and the stream that tells
 * an open page to read again when a commit lands. The reads and the fill are
 * `src/knowledge/product.ts`; this module carries them to a client.
 *
 * The stream is Server-Sent Events like the graph pages' (`graph-pages.ts`): a
 * `retry:` line first, `fill` events for the fill's progress, `pages` events
 * after each commit, and a comment now and then so a quiet product keeps its
 * connection.
 */
import { decodeSourceResponse, type SourceLanguage } from '../page-contract/source-response.js';
import { z } from 'zod';
import { here } from '../model/raise.js';
import { commandRequests, queryRequests } from './knowledge-contract.js';
import { GraphRefusal } from '../graph/validation.js';
import { parseRequest, readRequests } from '../graph/door-contract.js';
import { AuthoredRefusal } from '../graph/authored.js';
import type { ResetPlan } from '../knowledge/reset.js';
import { LOG_LEVELS, LOG_SOURCES } from '../knowledge/logs.js';
import { LoopRefusal } from '../loop/answer.js';
import { WikiReadError, type KnowledgeProduct } from '../knowledge/product.js';
import type { Handled, ReplyMaker } from './http.js';
import { choosableRoles, readSettings, writePluginsUnconfined, writeRole } from '../knowledge/settings.js';
import { probePluginSandbox } from '../plugin/sandbox-probe.js';
import { readKinds } from '../product/manifest/kinds.js';
import { MAX_EDITORIAL_REQUESTS } from '../knowledge/editorial.js';
import type { DraftEnv } from '../product/home.js';
import { manifestPublicationState } from '../product/manifest-publication-state.js';
import { renderDiagram, type DiagramRequest } from '../render/diagram-render.js';
import { diagramFailurePage } from '../render/diagram-failure.js';
import { stripEngineLocation } from './engine-location.js';

export interface KnowledgePart {
  operations?: import('../operations/contract.js').OperationContext;
  /** Who the product is, read from its manifest alone: it answers before the graph store is open. */
  identity: (request: Request) => Promise<Handled>;
  /** The product's GraphQL schema (decision 0036): the SDL its published manifest derives, as `application/graphql`. */
  graphqlSchema: (request: Request) => Promise<Handled>;
  /** One GraphQL operation against the product's graph (decision 0036, section 2): the one read API a page uses. */
  graphql: (request: Request) => Promise<Handled>;
  /** One entity's diagram rendered on the server (decision 0036, sections 7 and 8): Mermaid, LikeC4 or archify. */
  diagram: (request: Request) => Promise<Handled>;
  /** The authored writes (section 8: creating, updating and deleting a person's entity is a command, not a read). */
  authored: (request: Request) => Promise<Handled>;
  status: (request: Request) => Promise<Handled>;
  /** What the agent spent on one kind: per run, plugin run, field and model (madarch-stm0.4, decision 0035, item 22). */
  kindUsage: (request: Request) => Promise<Handled>;
  source: (request: Request) => Promise<Handled>;
  /** The newest run's trace as the run page states it: per step its time, its memory and its names. */
  run: (request: Request) => Promise<Handled>;
  /** One page of every log madarch keeps for this product: the server's, the fills', the plugins', the agents', the store's. */
  logs: (request: Request) => Promise<Handled>;
  /** The open problems the Problems page groups, and a count for the sidebar (workflow state, not a graph read). */
  problems: (request: Request) => Promise<Handled>;
  /** The product's Markdown documents and repositories (the frame's Sources page). */
  sources: (request: Request) => Promise<Handled>;
  agents: (request: Request) => Promise<Handled>;
  chooseAgent: (request: Request) => Promise<Handled>;
  products: (request: Request) => Promise<Handled>;
  reset: (request: Request) => Promise<Handled>;
  settings: (request: Request) => Promise<Handled>;
  problemDismiss: (request: Request) => Promise<Handled>;
  problemTask: (request: Request) => Promise<Handled>;
  refreshPlan: (request: Request) => Promise<Handled>;
  productSettings: (request: Request) => Promise<Handled>;
  agentChoices: (request: Request) => Promise<Handled>;
  /** Assigns one model role to an (agent, model) pair, or removes it (madarch-j6ho.2). */
  modelRole: (request: Request) => Promise<Handled>;
  /** The graph verdict coverage and rows, or the two budgets a run may spend (madarch-mwhd.1). */
  graphVerdicts: (request: Request) => Promise<Handled>;
  startFresh: (request: Request) => Promise<Handled>;
  journal: (request: Request) => Promise<Handled>;
}

/** The languages the source view names a file by, from its extension; a file it does not know is plain text. */
const SOURCE_LANGUAGES: Readonly<Record<string, SourceLanguage>> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', mjs: 'javascript', go: 'go', sql: 'sql', json: 'json', yaml: 'yaml', yml: 'yaml',
  md: 'markdown', proto: 'protobuf', prisma: 'prisma', sh: 'shell', toml: 'toml', mod: 'go',
};

/** The language of a source file, for the highlighting its view uses. */
function languageOf(path: string): SourceLanguage {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name === 'Dockerfile' || name.startsWith('Dockerfile.')) return 'dockerfile';
  if (name === 'Makefile') return 'makefile';
  return SOURCE_LANGUAGES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'text';
}

/** The largest file the source view shows whole. */
/** A git blob id: 40 or 64 hexadecimal digits, read character by character rather than by a pattern. */
function isBlobId(value: string): boolean {
  if (value.length !== 40 && value.length !== 64) return false;
  for (const character of value) if (!((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f'))) return false;
  return true;
}

const SOURCE_VIEW_BYTES = 2 * 1024 * 1024;

/** A write that is not JSON could be a form another site posted without a preflight: refused. */
function notJson(request: Request): string | undefined {
  return request.headers.get('content-type')?.toLowerCase().includes('application/json') === true ? undefined : 'the request body is JSON and says so (content-type: application/json)';
}

/**
 * A request another site's page made through the reader's browser: the browser says so in `Sec-Fetch-Site`, and what
 * starts an agent or installs an adapter is the reader's press in this wiki alone. A client that is no browser sends none.
 */
function foreign(request: Request): string | undefined {
  const site = request.headers.get('sec-fetch-site');
  return site === null || site === 'same-origin' || site === 'none'
    ? undefined
    : `this request was made from another site (Sec-Fetch-Site: ${site}); a fill, an agent choice or an adapter install is started only from this wiki's own page`;
}

/** The methods that read: a `HEAD` is what a `GET` means without a body, so it never takes a write's branch. */
function reads(request: Request): boolean {
  return request.method === 'GET' || request.method === 'HEAD';
}

export function createKnowledgePart(
  makers: Pick<ReplyMaker, 'json' | 'refused'> & { errorLog: (line: string) => void },
  product: KnowledgeProduct,
  /** The names of the products this server serves, for the selector; the one product alone when it serves one. */
  siblings: () => { name: string; folder: string }[],
  /** The environment the user's settings are found by (the madarch home); the process's own when left out. */
  env: DraftEnv = process.env,
): KnowledgePart {
  const { json, refused, errorLog } = makers;
  const blockedPublication = (allowPending = false) => {
    const publication = manifestPublicationState(product.folder);
    if (publication === undefined || publication.status === 'published' || (allowPending && publication.status === 'pending')) return undefined;
    const pending = publication.status === 'pending';
    const detail = pending ? 'The catalogue is being published. Please wait; no catalogue is available yet.' : publication.message;
    const prefix = pending ? '' : 'The catalogue could not be published: ';
    return { status: publication.status, detail: prefix + detail, message: prefix + stripEngineLocation(detail) };
  };
  const guarded = (what: string, work: (request: Request) => Promise<Handled>, needsPublication = true, allowPending = false) => async (request: Request): Promise<Handled> => {
    try {
      // Identity and product selection read no catalogue or schema and remain available during startup.
      const publication = needsPublication ? blockedPublication(allowPending) : undefined;
      if (publication !== undefined) {
        const response = json(503, {
          publication: publication.status,
          message: publication.message,
        });
        response.headers.set('cache-control', 'no-store');
        if (publication.status === 'pending') response.headers.set('retry-after', '1');
        return { response, refusal: `${here()}: ${publication.detail}` };
      }
      const querySchema = queryRequests[what];
      if (querySchema !== undefined && reads(request)) {
        const query = new URL(request.url).searchParams;
        const values: Record<string, string> = {};
        for (const [key, value] of query) {
          if (key in values) throw new GraphRefusal(`/${key}`, 'one selector value', query.getAll(key));
          values[key] = value;
        }
        parseRequest(querySchema, values);
        if (values['kind'] !== undefined) {
          const kinds = readKinds(product.folder);
          if (kinds.present && !kinds.manifest.kinds.has(values['kind']) && !(what === 'read the graph verdicts' && kinds.manifest.edges?.has(values['kind']))) throw new GraphRefusal('/kind', 'declared kind', values['kind']);
        }
      }
      const commandSchema = commandRequests[what];
      if (commandSchema !== undefined && !reads(request)) {
        const raw = await request.clone().text();
        let body: unknown = {};
        if (raw !== '') {
          try { body = JSON.parse(raw) as unknown; }
          catch { throw new GraphRefusal('', 'JSON object', raw); }
        }
        parseRequest(commandSchema, body);
      }
      return await work(request);
    } catch (error) {
      if (error instanceof GraphRefusal) return { response: json(400, { error: error.toJSON() }) };
      if (error instanceof AuthoredRefusal && error.refusal !== undefined) return { response: json(error.status, { error: error.refusal }) };
      if (error instanceof AuthoredRefusal) return refused(error.status, { message: stripEngineLocation(error.message), logMessage: error.message, ...(error.field === undefined ? {} : { field: error.field }), ...(error.conflict === undefined ? {} : { conflict: error.conflict }) });
      if (error instanceof LoopRefusal) return refused(error.status, { message: error.message });
      if (error instanceof WikiReadError) {
        errorLog(`the knowledge wiki could not ${what}: ${error.message}`);
        return refused(500, { message: error.message });
      }
      errorLog(`the knowledge wiki could not ${what}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      return refused(500, { message: `the wiki could not ${what}; the cause is in the server's log` });
    }
  };
  return {
    operations: {
      audience: 'published',
      permissions: ['read', 'discover', 'fill'],
      fill: product,
      graphReadRefusal: () => {
        const publication = blockedPublication();
        if (publication !== undefined) return { message: publication.message, retryable: publication.status === 'pending' };
      },
      read: async () => (await product.sharedGraphRead()).validated,
    },
    graphqlSchema: guarded('read the GraphQL schema', async () => ({
      response: new Response(await product.graphqlSchema(), { headers: { 'content-type': 'application/graphql; charset=utf-8' } }),
    }), false),
    graphql: guarded('run a GraphQL query', async (request) => {
      if (request.method !== 'POST') return refused(405, { message: `${import.meta.path}:1: a GraphQL operation is sent with POST` });
      const plain = notJson(request);
      if (plain !== undefined) return refused(415, { message: `${import.meta.path}:1: ${plain}` });
      let body: unknown;
      try { body = await request.json(); } catch { throw new GraphRefusal('', 'JSON operation envelope', null); }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new GraphRefusal('', 'operation envelope', body);
      const held = parseRequest(readRequests.graph_query, body) as Record<string, unknown>;
      if (typeof held['query'] !== 'string' || held['query'].trim() === '') return refused(400, { field: 'query', message: `${import.meta.path}:1: "query" is the GraphQL operation's text` });
      if (held['variables'] !== undefined && held['variables'] !== null && (typeof held['variables'] !== 'object' || Array.isArray(held['variables']))) return refused(400, { field: 'variables', message: `${import.meta.path}:1: "variables" is an object of the operation's variables` });
      if (held['operationName'] !== undefined && held['operationName'] !== null && typeof held['operationName'] !== 'string') return refused(400, { field: 'operationName', message: `${import.meta.path}:1: "operationName" is the name of the operation to run, or null` });
      if (held['lang'] !== undefined && typeof held['lang'] !== 'string') return refused(400, { field: 'lang', message: `${import.meta.path}:1: "lang" is the reader's interface language` });
      const answer = await product.graphql({
        query: held['query'],
        ...(held['variables'] === undefined || held['variables'] === null ? {} : { variables: held['variables'] as Readonly<Record<string, unknown>> }),
        ...(held['operationName'] === undefined ? {} : { operationName: held['operationName'] as string | null }),
        ...(held['lang'] === undefined ? {} : { lang: held['lang'] as string }),
      }, { products: () => ({ current: product.folder, products: siblings() }) });
      return { response: json(answer.status, answer.body) };
    }),
    diagram: guarded('render a diagram', async (request) => {
      const url = new URL(request.url);
      const entity = url.searchParams.get('entity') ?? '';
      if (entity.trim() === '') return refused(400, { field: 'entity', message: `${here()}: "entity" is the id of the entity whose diagram is drawn` });
      // The door's generated contract refused a name outside the three before this handler ran (decision 0039, items
      // 7 and 30), as it does for the answer and propose-task bodies: the handler reads the parsed name.
      const format = (url.searchParams.get('format') ?? '') as DiagramRequest['format'];
      const section = url.searchParams.get('section') ?? undefined;
      // A published section draws through the archify page or Mermaid's own ERD text (ALX-2962); LikeC4 has no
      // projection of one section's relation list.
      if (section !== undefined && ((format !== 'archify' && format !== 'mermaid') || !z.uuid().safeParse(entity).success)) {
        return refused(400, { field: 'section', message: `${here()}: a published diagram section is drawn by archify or mermaid and requires a graph entity UUID` });
      }
      const askedDepth = url.searchParams.get('depth');
      const depth = askedDepth === null ? undefined : Number(askedDepth);
      if (depth !== undefined && (!Number.isInteger(depth) || depth !== 1)) {
        return refused(400, { field: 'depth', message: `${here()}: "depth" is a whole number of levels, 1 or more, but only 1 is supported; it was ${JSON.stringify(askedDepth)}` });
      }
      const askedAbove = url.searchParams.get('aggregateAbove');
      const aggregateAbove = askedAbove === null ? undefined : Number(askedAbove);
      if (aggregateAbove !== undefined && (!Number.isInteger(aggregateAbove) || aggregateAbove < 1)) {
        return refused(400, { field: 'aggregateAbove', message: `${here()}: "aggregateAbove" is a whole number of neighbours, 1 or more; it was ${JSON.stringify(askedAbove)}` });
      }
      const lang = url.searchParams.get('lang') ?? undefined;
      const role = url.searchParams.get('role') ?? undefined;
      const rawParams = url.searchParams.get('params');
      let params: Readonly<Record<string, string>> | undefined;
      if (rawParams !== null) {
        const schema = z.record(z.string(), z.string());
        try { params = schema.parse(JSON.parse(rawParams)); } catch {
          return refused(400, { field: 'params', message: `${here()}: "params" must be a JSON object of route parameter strings` });
        }
      }
      // The product's own base, as the products-home server names it on the forwarded request: the product's handler
      // sees the path after the prefix, so the home passes the prefix in a header, and every node's page stands under
      // it (madarch-64o5.98). A server that serves one product at its root names none.
      const namedBase = request.headers.get('x-madarch-base') ?? '';
      const base = /^\/products\/[^/]+$/u.test(namedBase) ? namedBase : '';
      const answer = await renderDiagram(product, { entity: entity.trim(), format, section, base, depth, aggregateAbove, lang, role, params, hideIsolated: url.searchParams.get('hideIsolated') === '1' });
      if ('error' in answer) {
        // A picture that could not be drawn answers its own words and the depth a reader may try, not a server wait.
        const held = answer as { status: number; error: string; code?: string };
        // The archify tab is a document of its own, so a failure there is a page with one sentence in the reader's
        // language: never the server's JSON, and never a path inside the bundle (madarch-64o5.97).
        if (format === 'archify') {
          // The reader gets one sentence; the cause stays in the server's log, where an operator looks for it.
          errorLog(`${here()}: the archify diagram of ${entity} could not be drawn (${held.code ?? 'FAILED'}): ${held.error}`);
          const status = held.code === 'BAD_INPUT' ? 400 : held.code === 'TIMEOUT' ? 504 : section !== undefined && held.status === 404 ? 404 : 500;
          const response = new Response(diagramFailurePage('archify', lang), { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
          response.headers.set('cache-control', 'no-store');
          return { response };
        }
        // A picture that could not be drawn is a failed answer (the app shows it with a retry), never a partial page.
        return refused(held.code === 'BAD_INPUT' ? 400 : held.code === 'TIMEOUT' ? 504 : 500, { message: held.error, ...(held.code === undefined ? {} : { code: held.code }) });
      }
      if ('html' in answer) {
        if (answer.diagnostic !== undefined) errorLog(`${here()}: the Archify diagram of ${entity}: ${answer.diagnostic}`);
        const response = new Response(answer.html, { status: answer.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
        response.headers.set('cache-control', 'no-store');
        return { response };
      }
      return { response: json(answer.status, answer.body) };
    }),
    authored: guarded('change an authored entity', async (request) => {
      const url = new URL(request.url);
      const kind = url.searchParams.get('kind') ?? '';
      const uid = url.searchParams.get('uid') ?? undefined;
      // The authored *reads* are GraphQL's (section 8); the commands that change an entity are kept.
      const methods = { POST: 'create', PATCH: 'update', DELETE: 'delete' } as const;
      const action = methods[request.method as keyof typeof methods];
      if (action === undefined) return refused(405, { message: `${import.meta.path}:1: the authored write is POST, PATCH or DELETE; an authored entity is read through /graphql` });
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: `${import.meta.path}:1: ${crossSite}` });
      const plain = notJson(request);
      if (plain !== undefined) return refused(415, { message: `${import.meta.path}:1: ${plain}` });
      let raw: unknown;
      try { raw = await request.json(); } catch { return refused(400, { message: `${import.meta.path}:1: the request body must be JSON` }); }
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return refused(400, { message: `${import.meta.path}:1: the body is {values?, words?}` });
      const held = raw as Record<string, unknown>;
      for (const key of Object.keys(held)) if (key !== 'values' && key !== 'words') throw new GraphRefusal(`/${key}`, 'values or words', held[key]);
      if (held['words'] !== undefined && typeof held['words'] !== 'string') return refused(422, { field: 'words', message: `${import.meta.path}:1: words must be text, kept verbatim` });
      if (held['values'] !== undefined && (held['values'] === null || typeof held['values'] !== 'object' || Array.isArray(held['values']))) return refused(422, { field: 'values', message: `${import.meta.path}:1: values must be an object keyed by field` });
      const body = { ...(held['words'] === undefined ? {} : { words: held['words'] as string }), ...(held['values'] === undefined ? {} : { values: held['values'] as Readonly<Record<string, unknown>> }) };
      const match = request.headers.get('if-match');
      if (match !== null && !/^"[0-9]+"$/u.test(match)) return refused(400, { field: 'if-match', message: `${import.meta.path}:1: If-Match must contain one quoted entity revision from ETag` });
      const answer = await product.authored(action, kind, { ...body, ...(uid === undefined ? {} : { uid }), ...(match === null ? {} : { ifRevision: match.slice(1, -1) }) });
      const response = json(action === 'create' ? 201 : 200, answer);
      if (answer.entity !== undefined && 'revision' in answer.entity) response.headers.set('ETag', `"${String(answer.entity.revision)}"`);
      return { response };
    }),
    identity: guarded('read the product identity', async () => {
      const identity = product.product();
      if ('message' in identity) throw new WikiReadError(identity.message);
      return { response: json(200, { id: identity.id, name: identity.name, folder: identity.folder }) };
    }, false),
    status: guarded('read the product', async () => ({ response: json(200, await product.status()) }), false),
    kindUsage: guarded('read the kind\'s agent spend', async (request) => {
      const kind = new URL(request.url).searchParams.get('kind');
      if (kind === null || kind.trim() === '') return refused(400, { field: 'kind', message: '"kind" is required: a kind the manifest declares' });
      return { response: json(200, { usage: await product.kindUsage(kind) }) };
    }),
    source: guarded('read the source', async (request) => {
      const query = new URL(request.url).searchParams;
      const path = query.get('path');
      const repo = query.get('repo');
      if (path === null || path === '') return refused(400, { field: 'path', message: '"path" is required: the file, relative to its repository' });
      if (path.startsWith('/') || path.includes('\0') || path.split('/').includes('..')) {
        return refused(400, { field: 'path', message: `"${path}" is not a path inside a repository` });
      }
      // The source view answers the text the graph was filled with, at the commit it was filled from (section 8): a past
      // commit this graph cannot name is refused rather than answered with the current tree's bytes.
      if (query.has('at')) return refused(409, { field: 'at', message: `historical source is not covered: this graph holds the text of the commit it was filled from, and no other` });
      // A code file's text is read by the blob id the graph holds, through the plugin host (madarch-u3vw.16, decision
      // 0037): the graph names the bytes, git serves them, and a page asks for line ranges.
      if (repo !== null && repo !== '') {
        const askedFrom = query.get('from');
        const askedTo = query.get('to');
        const askedColumn = query.get('fromColumn');
        const askedBlob = query.get('blobId');
        const from = askedFrom === null ? 1 : Number(askedFrom);
        const to = askedTo === null ? undefined : Number(askedTo);
        const fromColumn = askedColumn === null ? undefined : Number(askedColumn);
        for (const [field, value] of [['from', from], ['to', to], ['fromColumn', fromColumn]] as const) {
          if (value !== undefined && (!Number.isInteger(value) || value < 1)) return refused(400, { field, message: `"${field}" is a line number, a whole number from 1` });
        }
        // A reader's later ranges name the blob its first answer held (the owner's review of madarch-u3vw.16): a blob id
        // is 40 or 64 hexadecimal digits, and one that no longer stands answers the current revision, marked `moved`.
        if (askedBlob !== null && !isBlobId(askedBlob)) return refused(400, { field: 'blobId', message: '"blobId" is the git blob id the first answer named: 40 or 64 hexadecimal digits' });
        const held = await product.fileText(repo, path, { from, ...(to === undefined ? {} : { to }), ...(fromColumn === undefined ? {} : { fromColumn }), ...(askedBlob === null ? {} : { blob: askedBlob }) });
        if (held !== undefined) return { response: json(200, { repo, language: languageOf(path), ...held }) };
      }
      const read = await product.source(repo === null || repo === '' ? null : repo, path);
      if (read === undefined) return refused(404, { field: 'path', message: `the graph holds no file ${path} in ${repo === null || repo === '' ? 'the product repository' : `the repository ${repo}`}: its blob is what the source view reads` });
      if (Buffer.byteLength(read.text) > SOURCE_VIEW_BYTES) return refused(413, { field: 'path', message: `the file ${path} is ${Buffer.byteLength(read.text)} bytes, past the ${SOURCE_VIEW_BYTES} the source view shows` });
      return { response: json(200, decodeSourceResponse({ repo: repo === '' ? null : repo, path, language: languageOf(path), commit: read.commit, text: read.text }, `${import.meta.path}:338`)) };
    }),
    run: guarded('read the run', async (request) => {
      const query = new URL(request.url).searchParams;
      const runId = query.get('run');
      const run = await product.runView(runId === null || runId === '' ? undefined : runId);
      if (run === null) return refused(404, { message: 'src/server/knowledge.ts:356: the store holds no such fill run' });
      return { response: json(200, { run }) };
    }),
    problems: guarded('list the problems', async (request) => {
      // A reader that leaves takes its own read with it: the bound covers a read nobody waits for any more (ALX-2081).
      const countOnly = new URL(request.url).searchParams.get('count') === '1';
      const listing = await product.problems(request.signal, countOnly).catch((error: unknown) => {
        if (request.signal.aborted && error === request.signal.reason) return undefined;
        throw error;
      });
      if (listing === undefined) return { response: new Response(null, { status: 499 }) };
      if (countOnly) return { response: json(200, { open: listing.open, closed: listing.closed, dismissed: listing.dismissed, sections: listing.sections }) };
      return { response: json(200, listing) };
    }),
    sources: guarded('list the sources', async () => ({ response: json(200, await product.sources()) })),
    logs: guarded('read the logs', async (request) => {
      const query = new URL(request.url).searchParams;
      const sources = (query.get('source') ?? '').split(',').map((name) => name.trim()).filter((name) => name !== '');
      for (const name of sources) {
        if (!(LOG_SOURCES as readonly string[]).includes(name)) return refused(400, { field: 'source', message: `"source" is one of ${LOG_SOURCES.join(', ')}, got ${JSON.stringify(name)}` });
      }
      const level = query.get('level');
      if (level !== null && !(LOG_LEVELS as readonly string[]).includes(level)) return refused(400, { field: 'level', message: `"level" is one of ${LOG_LEVELS.join(', ')}, got ${JSON.stringify(level)}` });
      const numbers: { from?: number; before?: number; limit?: number } = {};
      for (const key of ['from', 'before', 'limit'] as const) {
        const held = query.get(key);
        if (held === null || held === '') continue;
        const value = Number(held);
        if (!Number.isFinite(value) || value < 0) return refused(400, { field: key, message: `"${key}" is a whole number of milliseconds, got ${JSON.stringify(held)}` });
        numbers[key] = Math.floor(value);
      }
      const run = query.get('run');
      if (run !== null && run.trim() === '') return refused(400, { field: 'run', message: '"run" is a run id, got an empty one' });
      const text = query.get('q');
      return {
        response: json(200, product.logs({
          ...(sources.length === 0 ? {} : { sources: sources as import('../knowledge/logs.js').LogSourceName[] }),
          ...(level === null ? {} : { level: level as import('../knowledge/logs.js').LogLevel }),
          ...(run === null ? {} : { run }),
          ...(text === null || text === '' ? {} : { q: text }),
          ...numbers,
        })),
      };
    }),
    agents: guarded('list the agents', async () => ({ response: json(200, { agents: product.agentOffers(), chosen: product.chosenAgent() }) })),
    chooseAgent: guarded('choose the agent', async (request) => {
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      let body: unknown;
      try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const asked = body as { agent?: unknown; install?: unknown };
      if (typeof asked !== 'object' || asked === null || (asked.agent !== null && typeof asked.agent !== 'string')) return refused(400, { field: 'agent', message: '"agent" is required: claude-code, codex, or null for no agent' });
      const chosen = await product.chooseAgent(asked.agent, asked.install === true);
      if (!chosen.ok) return refused(chosen.status, { field: 'agent', message: chosen.message });
      return { response: json(200, { chosen: chosen.agent }) };
    }),
    settings: guarded('read the settings', async (request) => {
      // The settings file is the user's, outside any product: a failure on it is told whole, with its path.
      const settled = <T>(work: () => T): T => { try { return work(); } catch (error) { throw new WikiReadError((error as Error).message); } };
      // The roles are the product's own: the manifest declares them, the engine keeps none.
      const roles = choosableRoles(await product.declaredRoles());
      if (reads(request)) {
        const probe = await probePluginSandbox();
        const held = settled(() => readSettings(env, roles));
        return { response: json(200, { ...held, pluginsUnconfined: held.pluginsUnconfined ?? null, roles, pluginIsolation: { capable: probe.state === 'confined', reason: probe.reason } }) };
      }
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      let body: unknown;
      try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const asked = body as { role?: unknown; pluginsUnconfined?: unknown } | null;
      if (asked?.pluginsUnconfined !== undefined) {
        if (typeof asked.pluginsUnconfined !== 'boolean') return refused(400, { field: 'pluginsUnconfined', message: '"pluginsUnconfined" is true to run plugins without isolation on this machine, or false not to' });
        return { response: json(200, { ...settled(() => ({ ...readSettings(env, roles), pluginsUnconfined: writePluginsUnconfined(env, asked.pluginsUnconfined as boolean) })), roles, pluginIsolation: { capable: (await probePluginSandbox()).state === 'confined', reason: (await probePluginSandbox()).reason } }) };
      }
      const role = asked?.role;
      if (typeof role !== 'string' || !roles.includes(role)) return refused(400, { field: 'role', accepted: roles.join(', '), message: `"role" is ${JSON.stringify(role)}: the roles are ${roles.join(', ')}` });
      settled(() => writeRole(env, role, roles));
      const held = settled(() => readSettings(env, roles));
      return { response: json(200, { ...held, pluginsUnconfined: held.pluginsUnconfined ?? null, roles, pluginIsolation: { capable: (await probePluginSandbox()).state === 'confined', reason: (await probePluginSandbox()).reason } }) };
    }),
    reset: guarded('start over', async (request) => {
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: `${product.folder}:1: ${crossSite}` });
      // A GET asks what a reset would remove and keep (a HEAD asks the same, being a GET without a body); a POST does it.
      if (reads(request)) return { response: json(200, await product.resetPlan()) };
      let expected: ResetPlan | undefined;
      if (request.headers.get('content-type')?.includes('application/json')) {
        let body: unknown;
        try { body = await request.json(); } catch (error) { return refused(400, { message: `${product.folder}:1: the request body is not JSON: ${(error as Error).message}` }); }
        const preview = (body as { preview?: unknown } | null)?.preview;
        if (preview !== undefined) {
          if (preview === null || typeof preview !== 'object' || (['store', 'agentPages', 'keptPages', 'unansweredQuestions', 'keptAnswers'] as const).some((key) => !Array.isArray((preview as Record<string, unknown>)[key]) || ((preview as Record<string, unknown>)[key] as unknown[]).some((entry) => typeof entry !== 'string'))) return refused(400, { message: `${product.folder}:1: preview is the complete reset plan returned by GET /api/reset` });
          expected = preview as ResetPlan;
        }
      }
      const done = await product.reset(expected);
      if (!done.ok) return refused(409, { message: done.message });
      return { response: json(200, done.plan) };
    }),
    problemDismiss: guarded('record that a problem is not one', async (request) => {
      const crossSite = foreign(request); if (crossSite !== undefined) return refused(403, { message: crossSite });
      const plain = notJson(request); if (plain !== undefined) return refused(415, { message: plain });
      let body: unknown; try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const value = body as { id?: unknown; reason?: unknown } | null;
      if (typeof value?.id !== 'string' || value.id.trim() === '') return refused(400, { field: 'id', message: '"id" is the problem the page listed' });
      if (typeof value.reason !== 'string') return refused(400, { field: 'reason', message: '"reason" is required: why the problem is not one' });
      try {
        return { response: json(201, await product.dismissProblem(value.id, value.reason)) };
      } catch (error) {
        if (error instanceof LoopRefusal) return refused(error.status, { field: error.status === 404 ? 'id' : 'reason', message: error.message });
        throw error;
      }
    }),
    problemTask: guarded('create a task from a problem', async (request) => {
      const crossSite = foreign(request); if (crossSite !== undefined) return refused(403, { message: crossSite });
      const plain = notJson(request); if (plain !== undefined) return refused(415, { message: plain });
      let body: unknown; try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const id = (body as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || id.trim() === '') return refused(400, { field: 'id', message: '"id" is the problem the page listed' });
      try {
        return { response: json(201, await product.createProblemTask(id)) };
      } catch (error) {
        if (error instanceof LoopRefusal) return refused(error.status, { field: 'id', message: error.message });
        throw error;
      }
    }),
    refreshPlan: guarded('plan the refresh', async (request) => {
      const language = new URL(request.url).searchParams.get('language');
      if (language !== null && language !== 'en' && language !== 'ru') return refused(400, { field: 'language', message: `"language" is en or ru, got ${JSON.stringify(language)}` });
      return { response: json(200, await product.refreshPlan(language ?? undefined)) };
    }),
    productSettings: guarded('read the product settings', async (request) => {
      if (reads(request)) return { response: json(200, await product.settingsView()) };
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      const plain = notJson(request);
      if (plain !== undefined) return refused(415, { message: plain });
      let body: unknown;
      try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const asked = body as { language?: unknown; model?: unknown; reasoning?: unknown; editorialRequestsPerPage?: unknown; pauseAfterTokens?: unknown } | null;
      if (asked === null || typeof asked !== 'object') return refused(400, { message: 'the body is { language?, model?, reasoning?, editorialRequestsPerPage?, pauseAfterTokens? }' });
      for (const field of ['model', 'reasoning'] as const) {
        const value = asked[field];
        if (value !== undefined && value !== null && typeof value !== 'string') return refused(400, { field, message: `"${field}" is a value the agent reports, or null for the agent's own` });
      }
      if (asked.editorialRequestsPerPage !== undefined) {
        if (typeof asked.editorialRequestsPerPage !== 'number') return refused(400, { field: 'editorialRequestsPerPage', message: `"editorialRequestsPerPage" is the most revision requests one page may receive: an integer from 0 to ${MAX_EDITORIAL_REQUESTS}` });
        const saved = await product.setEditorialRequestsPerPage(asked.editorialRequestsPerPage);
        if (!saved.ok) return refused(saved.status, { field: 'editorialRequestsPerPage', message: saved.message });
      }
      if (asked.pauseAfterTokens !== undefined) {
        if (asked.pauseAfterTokens !== null && (typeof asked.pauseAfterTokens !== 'number' || !Number.isInteger(asked.pauseAfterTokens) || asked.pauseAfterTokens < 1)) {
          return refused(400, { field: 'pauseAfterTokens', message: '"pauseAfterTokens" is the spend after which a fill pauses: a positive whole number, or null for no pause' });
        }
        const saved = await product.setPauseAfterTokens(asked.pauseAfterTokens as number | null);
        if (!saved.ok) return refused(saved.status, { field: 'pauseAfterTokens', message: saved.message });
      }
      if (asked.language !== undefined) {
        if (typeof asked.language !== 'string') return refused(400, { field: 'language', message: '"language" is the language the pages are written in: en or ru' });
        const saved = await product.setLanguage(asked.language);
        if (!saved.ok) return refused(409, { field: 'language', message: saved.message });
      }
      if (asked.model !== undefined || asked.reasoning !== undefined) {
        const chosen = await product.chooseModel(asked.model as string | null | undefined, asked.reasoning as string | null | undefined);
        if (!chosen.ok) return refused(chosen.status, { message: chosen.message });
      }
      return { response: json(200, await product.settingsView()) };
    }),
    agentChoices: guarded('ask the agent for its models', async (request) => {
      // Asking starts the agent's adapter on this machine: only this wiki's own page may.
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      const query = new URL(request.url).searchParams;
      const addressed = query.get('agent');
      const answer = addressed === null
        ? await product.agentChoices(query.get('fresh') === '1')
        : await product.agentChoicesForRole(addressed, query.get('fresh') === '1');
      if (!answer.ok) return refused(409, { message: answer.message });
      return { response: json(200, answer) };
    }),
    modelRole: guarded('assign the model role', async (request) => {
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      const plain = notJson(request);
      if (plain !== undefined) return refused(415, { message: plain });
      let body: unknown;
      try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const asked = body as { role?: unknown; agent?: unknown; model?: unknown; reasoning?: unknown; install?: unknown } | null;
      if (typeof asked?.role !== 'string') return refused(400, { field: 'role', message: '"role" is required: writing, classification, analysis or editing' });
      if (asked.agent !== null && typeof asked.agent !== 'string') return refused(400, { field: 'agent', message: '"agent" is an agent id, or null to remove the role' });
      for (const field of ['model', 'reasoning'] as const) {
        const value = asked[field];
        if (value !== undefined && value !== null && typeof value !== 'string') return refused(400, { field, message: `"${field}" is a value the agent reports, or null for the agent's own` });
      }
      if (asked.install !== undefined && typeof asked.install !== 'boolean') return refused(400, { field: 'install', message: '"install" is true or false' });
      const done = await product.chooseRole(asked.role, asked.agent, asked.model as string | null | undefined, asked.reasoning as string | null | undefined, asked.install === true);
      if (!done.ok) return refused(done.status, { field: done.message.includes('role') ? 'role' : done.message.includes('agent') ? 'agent' : undefined, message: done.message });
      return { response: json(200, { role: done.role, pair: done.pair, roles: product.modelRoles() }) };
    }),
    graphVerdicts: guarded('read the graph verdicts', async (request) => {
      if (reads(request)) {
        const query = new URL(request.url).searchParams;
        if (query.get('peek') === '1') {
          const state = product.graphVerdictSettings();
          return { response: json(200, {
            file: state.file, budgets: state.budgets, cached: true,
            metrics: { checked: 0, reused: state.report?.totals.items ?? 0, judgeItems: 0, modelCalls: 0 },
            ...(state.report === undefined ? {} : { report: state.report }),
            total: state.report?.totals.items ?? 0, offset: 0, limit: 0, rows: [],
          }) };
        }
        const verdict = query.get('verdict');
        // `non-valid` is what the settings page reads: every row a person still has to look at, valid ones excluded.
        if (verdict !== null && verdict !== 'valid' && verdict !== 'invalid' && verdict !== 'unreviewed' && verdict !== 'non-valid') return refused(400, { field: 'verdict', accepted: 'valid, invalid, unreviewed or non-valid', message: `"verdict" is ${JSON.stringify(verdict)}` });
        const role = query.get('role');
        if (role !== null && role !== 'node' && role !== 'edge') return refused(400, { field: 'role', accepted: 'node or edge', message: `"role" is ${JSON.stringify(role)}` });
        const kind = query.get('kind');
        const askedLimit = query.get('limit');
        const limit = askedLimit === null ? 200 : Number(askedLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return refused(400, { field: 'limit', accepted: '1 to 1000', message: `"limit" is ${JSON.stringify(askedLimit)}` });
        const askedOffset = query.get('offset');
        const offset = askedOffset === null ? 0 : Number(askedOffset);
        if (!Number.isInteger(offset) || offset < 0) return refused(400, { field: 'offset', accepted: 'a whole number from 0', message: `"offset" is ${JSON.stringify(askedOffset)}` });
        const view = await product.graphVerdicts({ force: query.get('force') === '1' });
        const all = view.rows.filter((row) => (verdict === null || (verdict === 'non-valid' ? row.verdict !== 'valid' : row.verdict === verdict)) && (role === null || row.role === role) && (kind === null || row.kind === kind));
        const rows = all.slice(offset, offset + limit);
        return { response: json(200, { file: view.file, budgets: view.budgets, cached: view.cached, metrics: view.metrics, report: view.report, total: all.length, offset, limit, rows }) };
      }
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      const plain = notJson(request);
      if (plain !== undefined) return refused(415, { message: plain });
      let body: unknown;
      try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
      const asked = body as { itemsPerRun?: unknown; modelCallsPerRun?: unknown } | null;
      if (asked === null || typeof asked !== 'object') return refused(400, { message: 'the body is { itemsPerRun, modelCallsPerRun }' });
      if (typeof asked.itemsPerRun !== 'number') return refused(400, { field: 'itemsPerRun', message: `"itemsPerRun" is ${JSON.stringify(asked.itemsPerRun)}: a whole number of items, 0 or more` });
      if (typeof asked.modelCallsPerRun !== 'number') return refused(400, { field: 'modelCallsPerRun', message: `"modelCallsPerRun" is ${JSON.stringify(asked.modelCallsPerRun)}: a whole number of judge calls, 0 or more` });
      const done = product.setGraphVerdictBudgets(asked.itemsPerRun, asked.modelCallsPerRun);
      if (!done.ok) return refused(done.status, { message: done.message });
      const state = product.graphVerdictSettings();
      return { response: json(200, { budgets: done.budgets, ...(state.report === undefined ? {} : { report: state.report }) }) };
    }),
    startFresh: guarded('start from scratch', async (request) => {
      const crossSite = foreign(request);
      if (crossSite !== undefined) return refused(403, { message: crossSite });
      let expected: ResetPlan | undefined;
      if (request.headers.get('content-type')?.includes('application/json')) {
        let body: unknown;
        try { body = await request.json(); } catch (error) { return refused(400, { message: `the request body is not JSON: ${(error as Error).message}` }); }
        const preview = (body as { preview?: unknown } | null)?.preview;
        if (preview !== undefined) {
          if (preview === null || typeof preview !== 'object' || (['store', 'agentPages', 'keptPages', 'unansweredQuestions', 'keptAnswers'] as const).some((key) => !Array.isArray((preview as Record<string, unknown>)[key]) || ((preview as Record<string, unknown>)[key] as unknown[]).some((entry) => typeof entry !== 'string'))) return refused(400, { message: 'preview is the complete reset plan returned by GET /api/reset' });
          expected = preview as ResetPlan;
        }
      }
      const done = await product.startFresh(expected);
      if (!done.ok) return refused(409, { message: done.message });
      return { response: json(202, done) };
    }),
    journal: guarded('read the agent journal', async (request) => {
      const query = new URL(request.url).searchParams;
      const id = query.get('id');
      if (id === null || id.trim() === '') return refused(400, { field: 'id', message: '"id" is required: the id of the page an agent wrote (product:<slug> or domain:<slug>)' });
      const run = query.get('run');
      if (run !== null && !/^run-[A-Za-z0-9-]+$/.test(run)) return refused(400, { field: 'run', message: `"run" is a run id like run-20261023T120000000Z-ab12, got ${JSON.stringify(run)}` });
      try {
        return { response: json(200, product.journalOf(id, run ?? undefined)) };
      } catch (error) {
        if (error instanceof WikiReadError) return refused(400, { field: 'id', message: error.message });
        throw error;
      }
    }),
    products: guarded('list the products', async () => ({ response: json(200, { current: product.folder, products: siblings() }) }), false),
  };
}
