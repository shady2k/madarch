/**
 * The reads and names of decision 0036, section 8, read from the source.
 *
 * Two things the decision asks of the server's page and API layer are about text rather than about the import graph,
 * so they are read here from the syntax tree:
 *
 * - **graphql-only-reads**: every route the server answers is `/graphql`, `/graphql/schema`, or one of the routes
 *   section 8 keeps because it is not graph data — the product identity and status, the event stream, a source file's
 *   text, the fill, its plan and its runs, the run's trace, the agents and settings, the journal, the kind usage, the refresh plan,
 *   the resets, the graph verdicts, the page rewrite and start-fresh commands, the answer/correction and problem/task
 *   writes, and the model mode's `/models`, `/views` and `/sources`. A read of a page, a block, a catalogue, a search, a
 *   statement, a neighborhood, a view or a document is GraphQL's.
 * - **no-kind-names**: the server and the GraphQL layer name no kind. The kinds are the product's data, declared in its
 *   catalogue; a route, a status or a schema that names one is a second source of truth. (Starter data may name them:
 *   `catalog/` is data.)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getLocation, Kind, parse, Source, visit, type DocumentNode } from 'graphql';
import { parse as parseYaml } from 'yaml';
import { kindTypeNameOf, typeNameOf } from '../../../src/graphql/names.js';
import { parseSync } from '@swc/core';
import { existsSync } from 'node:fs';
import { absolutePathOf, moduleSet, type ModuleSet } from './sources.js';
import { orderedViolations, type ArchitectureViolation } from './violation.js';

/**
 * The routes section 8 keeps, with the graph's own one: everything else is read through `/graphql`. `*` is a route kept
 * for every method; an entry with a method keeps only that method (`/api/authored` keeps its writes and not its read).
 */
export interface AllowedRoute {
  readonly method: string;
  readonly path: string;
}

export const ALLOWED_ROUTES: readonly AllowedRoute[] = [
  { method: '*', path: '/graphql' },
  { method: '*', path: '/graphql/schema' },
  // A rendered diagram (decision 0036, sections 7 and 8): a picture served to clients on request, built by the
  // renderer from the graph read layer — not a read surface of its own, and the same answer for the same revision.
  { method: '*', path: '/render/diagram' },
  // The daemon's own proof (madarch-64o5.80): a start asks the process that answers on its port for an HMAC of a nonce,
  // so a stranger's server on the port is not read as the child. It reads no graph at all — it is the process's own
  // identity, like the product's identity and status beside it.
  { method: '*', path: '/api/daemon' },
  { method: '*', path: '/api/events' },
  { method: '*', path: '/api/product' },
  { method: '*', path: '/api/products' },
  { method: '*', path: '/api/status' },
  { method: '*', path: '/api/source' },
  { method: '*', path: '/api/kind-usage' },
  { method: '*', path: '/api/run' },
  { method: '*', path: '/api/fill' },
  { method: '*', path: '/api/fill-plan' },
  { method: '*', path: '/api/fill-selected' },
  { method: '*', path: '/api/fill-runs' },
  // Every log madarch keeps, one page at a time (madarch-64o5.88): the server's records, the fills', each plugin's
  // standard error, the agent units' exchanges, the store's PostgreSQL log and a run's spans — the machine's evidence,
  // not graph data.
  { method: '*', path: '/api/logs' },
  { method: '*', path: '/api/problems' },
  { method: '*', path: '/api/sources' },
  { method: '*', path: '/api/pause' },
  { method: '*', path: '/api/stop' },
  // The two commands a paused fill run takes (owner's decision, 2026-11-30): «Добавить бюджет и продолжить» and
  // «Завершить с тем, что собрано». They are the same run's control as its pause and stop, not a read of graph data.
  // The partial end's address is the one the decision's card names, `/api/partial` (review ALX-2214).
  { method: '*', path: '/api/resume' },
  { method: '*', path: '/api/partial' },
  { method: '*', path: '/api/agents' },
  { method: '*', path: '/api/agent' },
  { method: '*', path: '/api/agent-choices' },
  { method: '*', path: '/api/model-role' },
  { method: '*', path: '/api/settings' },
  { method: '*', path: '/api/product-settings' },
  { method: '*', path: '/api/journal' },
  { method: '*', path: '/api/refresh-plan' },
  { method: '*', path: '/api/reset' },
  { method: '*', path: '/api/graph-verdicts' },
  { method: '*', path: '/api/rewrite-pages' },
  { method: '*', path: '/api/start-fresh' },
  { method: '*', path: '/api/problem-dismiss' },
  { method: '*', path: '/api/problem-task' },
  // The authored writes are commands section 8 keeps; the authored reads are GraphQL's.
  { method: 'POST', path: '/api/authored' },
  { method: 'PATCH', path: '/api/authored' },
  { method: 'DELETE', path: '/api/authored' },
  // The fill's own unit tool channel: a unit's MCP server forwards its calls here, and it is not a page read.
  { method: 'POST', path: '/api/fill/unit/tool' },
  { method: '*', path: '/models' },
  { method: '*', path: '/views' },
  { method: '*', path: '/sources' },
];

/** The route table's module: where every HTTP route stands, one entry each. */
const ROUTE_MODULE = 'src/server/http.ts';

/**
 * The folders whose literals must name no kind (section 8): the server's page and API layer, the GraphQL API, the
 * knowledge modules that remain, and the app. The catalogue itself is data and names them freely.
 */
export const KIND_FREE_FOLDERS: readonly string[] = ['src/server', 'src/graphql', 'src/knowledge', 'wiki/app/src'];

/** The folders the module set of this rule holds: the product's, plus the app's own package. */
export const RULE_FOLDERS: readonly string[] = ['src', 'scripts', 'wiki/app/src'];

/** One node of a parsed module, as this rule walks it. */
type Node = Record<string, unknown>;

/** The 1-based line a byte offset falls on. */
function lineAt(bytes: Uint8Array, byteOffset: number): number {
  let line = 1;
  const end = Math.min(Math.max(byteOffset - 1, 0), bytes.length);
  for (let index = 0; index < end; index += 1) if (bytes[index] === 0x0a) line += 1;
  return line;
}

function parseModule(root: string, file: string): { ast: Node; bytes: Uint8Array; source: string } {
  const path = absolutePathOf(root, file);
  const source = readFileSync(path, 'utf8');
  let ast: unknown;
  try {
    ast = parseSync(source, file.endsWith('.tsx') ? { syntax: 'typescript', tsx: true, decorators: true } : { syntax: 'typescript', decorators: true });
  } catch (error) {
    throw new Error(`${path}:1: the module could not be parsed by swc: ${(error as Error).message}`);
  }
  return { ast: ast as Node, bytes: new TextEncoder().encode(source), source };
}

/** Every node of a tree, in source order. */
function* nodesOf(value: unknown): Generator<Node> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodesOf(item);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const node = value as Node;
  yield node;
  for (const [key, entry] of Object.entries(node)) {
    if (key === 'span' || key === 'ctxt') continue;
    yield* nodesOf(entry);
  }
}

/** The `API` map of `src/knowledge/addresses.ts`: each member's literal path. */
function apiRoutesOf(root: string): Map<string, string> {
  const { ast } = parseModule(root, 'src/knowledge/addresses.ts');
  const routes = new Map<string, string>();
  for (const node of nodesOf(ast)) {
    if (node['type'] !== 'VariableDeclarator') continue;
    const id = node['id'] as Node | undefined;
    const init = node['init'] as Node | undefined;
    const object = unwrap(init);
    if (id?.['type'] !== 'Identifier' || id['value'] !== 'API' || object?.['type'] !== 'ObjectExpression') continue;
    for (const property of object['properties'] as Node[]) {
      if (property['type'] !== 'KeyValueProperty') continue;
      const key = property['key'] as Node;
      const value = property['value'] as Node;
      if (key['type'] === 'Identifier' && value['type'] === 'StringLiteral') routes.set(String(key['value']), String(value['value']));
    }
  }
  return routes;
}

/** An expression with its type-only wrappers taken off: `{ ... } as const` is an object literal. */
function unwrap(expression: Node | undefined): Node | undefined {
  let held = expression;
  while (held !== undefined && held !== null && ['TsAsExpression', 'TsConstAssertion', 'TsSatisfiesExpression', 'ParenthesisExpression'].includes(String(held['type']))) {
    held = held['expression'] as Node | undefined;
  }
  return held ?? undefined;
}

/** The module-level string constants of one module, by name: a route written as one is read here. */
function stringConstantsOfModule(root: string, file: string): Map<string, string> {
  const { ast } = parseModule(root, file);
  const constants = new Map<string, string>();
  for (const node of nodesOf(ast)) {
    if (node['type'] !== 'VariableDeclarator') continue;
    const id = node['id'] as Node | undefined;
    const init = node['init'] as Node | undefined;
    const literal = unwrap(init);
    if (id?.['type'] === 'Identifier' && literal?.['type'] === 'StringLiteral') {
      const value = String(literal['value']);
      if (value.startsWith('/')) constants.set(String(id['value']), value);
    }
  }
  return constants;
}

/** The string constants `file` imports from the repository's own modules, resolved through the module that exports them. */
function importedStringConstantsOf(root: string, file: string): Map<string, string> {
  const { ast } = parseModule(root, file);
  const constants = new Map<string, string>();
  const visit = (node: Node): void => {
    if (node['type'] !== 'ImportDeclaration') return;
    const specifier = String((node['source'] as Node | undefined)?.['value'] ?? '');
    if (!specifier.startsWith('.')) return;
    const joined = resolveImport(dirnamePosix(file), specifier);
    const base = joined.endsWith('.js') ? joined.slice(0, -3) : joined;
    const target = [`${base}.ts`, `${base}.tsx`, `${joined}`].find((candidate) => existsSync(absolutePathOf(root, candidate)));
    if (target === undefined) return;
    const exported = stringConstantsOfModule(root, target);
    for (const one of node['specifiers'] as Node[] ?? []) {
      if (one['type'] !== 'ImportSpecifier') continue;
      // `import { X }` carries no `imported` name in this parser: the local name is the exported one.
      const local = String((one['local'] as Node | undefined)?.['value'] ?? '');
      const imported = String((one['imported'] as Node | undefined)?.['value'] ?? local);
      const value = exported.get(imported);
      if (value !== undefined) constants.set(local, value);
    }
  };
  for (const node of nodesOf(ast)) visit(node);
  return constants;
}

/** A module's directory, as a `/`-separated path from the repository root. */
function dirnamePosix(file: string): string {
  const cut = file.lastIndexOf('/');
  return cut < 0 ? '' : file.slice(0, cut);
}

/** `a/b/../c` as `a/c`, so an import resolves to the path the module set knows. */
function resolveImport(dirname: string, specifier: string): string {
  const parts = [...dirname.split('/'), ...specifier.split('/')].filter((part) => part !== '' && part !== '.');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** The path an expression names, when it is a literal, a constant, or a member of the API map. */
function pathOf(expression: Node | undefined, constants: ReadonlyMap<string, string>, api: ReadonlyMap<string, string>): string | undefined {
  if (expression === undefined) return undefined;
  if (expression['type'] === 'StringLiteral') return String(expression['value']);
  // A template with no substitution names one path: it is read as that path, and then checked like a literal.
  if (expression['type'] === 'TemplateLiteral') {
    const expressions = Array.isArray(expression['expressions']) ? (expression['expressions'] as unknown[]) : [];
    const quasis = Array.isArray(expression['quasis']) ? (expression['quasis'] as Node[]) : [];
    return expressions.length === 0 && quasis.length === 1 ? String((quasis[0]?.['cooked'] ?? quasis[0]?.['raw']) ?? '') : undefined;
  }
  if (expression['type'] === 'Identifier') return constants.get(String(expression['value']));
  if (expression['type'] === 'MemberExpression') {
    const object = expression['object'] as Node;
    const property = expression['property'] as Node;
    if (object['type'] === 'Identifier' && object['value'] === 'API' && property['type'] === 'Identifier') return api.get(String(property['value']));
  }
  return undefined;
}

/** The methods a registration's first argument names, when they are literals; undefined when they cannot be read. */
function methodsOf(expression: Node | undefined): string[] | undefined {
  if (expression === undefined) return undefined;
  if (expression['type'] === 'StringLiteral') return [String(expression['value']).toUpperCase()];
  if (expression['type'] !== 'ArrayExpression') return undefined;
  const elements = (Array.isArray(expression['elements']) ? (expression['elements'] as Node[]) : []).map((element) => (element?.['expression'] as Node | undefined) ?? element);
  const methods: string[] = [];
  for (const element of elements) {
    if (element?.['type'] !== 'StringLiteral') return undefined;
    methods.push(String(element['value']).toUpperCase());
  }
  return methods.length === 0 ? undefined : methods;
}

/**
 * The addresses the products home's own app answers: the page that opens a product, the app's built files at the
 * home's root, the products its selector offers, the process's own unit tool and daemon proof, and each product's
 * wiki under `/products/<folder>/`. The home is not the API app; a new address there is a deliberate line in this
 * list, in the commit that adds it, so no home route answers without this check reading it.
 */
export const ALLOWED_HOME_ROUTES: readonly AllowedRoute[] = [
  { method: '*', path: '/' },
  { method: '*', path: '/assets' },
  { method: '*', path: '/assets/*' },
  { method: '*', path: '/fonts/*' },
  { method: 'GET', path: '/api/products' },
  // A unit's own MCP server posts here whether the server serves a home of products or one product (madarch-tzte.22.2).
  { method: '*', path: '/api/fill/unit/tool' },
  // The daemon's own proof answers for the process, not for one product (madarch-64o5.80).
  { method: '*', path: '/api/daemon' },
  { method: '*', path: '/products/:product' },
  { method: '*', path: '/products/:product/*' },
];

/** The handler names Hono's app answers with, beside `on`: a route registered on an app is one of these calls. */
const HONO_METHODS: readonly string[] = ['on', 'get', 'post', 'put', 'patch', 'delete', 'all'];

/** The calls that attach a whole child app: a mount is read through, with its prefix applied, and refused on `app`. */
const HONO_MOUNTS: readonly string[] = ['route', 'mount'];

/**
 * The calls that register a route on the server's API app: `route(method, path, handler)`, the one helper the app is
 * built through. The helper's own `app.on(...)` is not one of them, so a registration outside the helper is refused by
 * the caller rather than read as a route.
 */
function routeCallsOf(ast: Node): Node[] {
  const calls: Node[] = [];
  for (const node of nodesOf(ast)) {
    if (node['type'] !== 'CallExpression') continue;
    const callee = node['callee'] as Node | undefined;
    if (callee?.['type'] === 'Identifier' && callee['value'] === 'route') calls.push(node);
  }
  return calls;
}

/** The byte range of the `route` helper's own body, where the app's one `app.on(...)` stands. */
function routeHelperRange(ast: Node): { start: number; end: number } | undefined {
  for (const node of nodesOf(ast)) {
    if (node['type'] !== 'VariableDeclarator') continue;
    const id = node['id'] as Node | undefined;
    if (id?.['type'] !== 'Identifier' || id['value'] !== 'route') continue;
    const span = node['span'] as { start: number; end: number } | undefined;
    const init = node['init'] as Node | undefined;
    if (span !== undefined && init?.['type'] === 'ArrowFunctionExpression') return span;
  }
  return undefined;
}

/** One route the server answers, read from the syntax tree of the module that registers it. */
interface Registration {
  /** The module the registration is written in: a mounted child app keeps its own. */
  readonly source: string;
  readonly line: number;
  /** `api` is the app the one `route(...)` helper builds; `home` is the products home. */
  readonly app: 'api' | 'home';
  /** The call's own name: `route`, `get`, `all`, `on`, `mount`. */
  readonly callName: string;
  /** The methods the route answers, or undefined when the call does not spell them. */
  readonly methods: readonly string[] | undefined;
  /** The full path, every mount prefix applied; undefined when the call does not spell a literal path. */
  readonly path: string | undefined;
  /** The path as written, for a message that names what the check could not read. */
  readonly written: string;
  /** The method argument as written, for the same message. */
  readonly writtenMethod: string;
  /** The handler expression, when the registration has one. */
  readonly handler: Node | undefined;
  /** Set on a mount whose child app this check could not resolve. */
  readonly unresolvedMount?: boolean;
  /** Set on a route the API app answers outside the one `route(...)` helper. */
  readonly outsideHelper?: boolean;
}

/** A module's string constants and the ones it imports: the names a route path may be written with. */
function constantsOf(root: string, source: string): Map<string, string> {
  return new Map([...stringConstantsOfModule(root, source), ...importedStringConstantsOf(root, source)]);
}

/** A mounted app and the module that declares it. */
interface MountedApp {
  readonly file: string;
  readonly name: string;
}

/**
 * The app a name stands for in `source`: a `new Hono()` declared there, or a named import of a module of the
 * repository. A name that resolves to neither is a mount this check cannot read.
 */
function mountedAppOf(root: string, source: string, name: string): MountedApp | undefined {
  const { ast } = parseModule(root, source);
  const declared = [...nodesOf(ast)].some((node) => {
    if (node['type'] !== 'VariableDeclarator') return false;
    const id = node['id'] as Node | undefined;
    const init = node['init'] as Node | undefined;
    const ctor = init?.['callee'] as Node | undefined;
    return id?.['type'] === 'Identifier' && id['value'] === name && init?.['type'] === 'NewExpression' && ctor?.['type'] === 'Identifier' && ctor['value'] === 'Hono';
  });
  if (declared) return { file: source, name };
  for (const node of nodesOf(ast)) {
    if (node['type'] !== 'ImportDeclaration') continue;
    const specifier = String((node['source'] as Node | undefined)?.['value'] ?? '');
    if (!specifier.startsWith('.')) continue;
    for (const binding of (node['specifiers'] as Node[] | undefined) ?? []) {
      if (binding['type'] !== 'ImportSpecifier') continue;
      const local = binding['local'] as Node | undefined;
      if (local?.['value'] !== name) continue;
      const imported = String((binding['imported'] as Node | undefined)?.['value'] ?? name);
      const joined = resolveImport(dirnamePosix(source), specifier);
      const base = joined.endsWith('.js') ? joined.slice(0, -3) : joined;
      const target = [`${base}.ts`, `${base}.tsx`, joined].find((candidate) => existsSync(absolutePathOf(root, candidate)));
      return target === undefined ? undefined : { file: target, name: imported };
    }
  }
  return undefined;
}

/** A mount's path and the path it carries, joined into the full address the server answers. */
function joinPath(prefix: string, path: string): string {
  if (prefix === '' || prefix === '/') return path;
  const left = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  return `${left}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Every route the server answers, from the modules that register them: the calls of the one `route(...)` helper, the
 * calls on `app` and `homeApp`, and the routes of every child app mounted with `app.route(...)` or
 * `homeApp.route(...)`, each with its mount prefix applied. Both policies of this module read this one tree, so a
 * route one policy reads is a route the other reads too, and a mount is read rather than refused.
 */
function registrationsOf(root: string): Registration[] {
  const api = apiRoutesOf(root);
  const found: Registration[] = [];
  const visited = new Set<string>();
  const reader = new TextDecoder();

  const walk = (source: string, appName: string, prefix: string, app: 'api' | 'home'): void => {
    const identity = `${source}:${appName}`;
    if (visited.has(identity)) return;
    visited.add(identity);
    const { ast, bytes } = parseModule(root, source);
    const constants = constantsOf(root, source);
    const written = (expression: Node | undefined): string => {
      const span = expression?.['span'] as { start: number; end: number } | undefined;
      if (span === undefined) return '<no path>';
      return reader.decode(bytes.subarray(Math.max(span.start - 1, 0), Math.max(span.end - 1, 0))).replaceAll('\n', ' ').trim();
    };
    // The helper's own `app.on(...)` is the one registration the helper makes; every other `app.<name>` is refused.
    const helper = app === 'api' && source === ROUTE_MODULE ? routeHelperRange(ast) : undefined;
    for (const node of nodesOf(ast)) {
      if (node['type'] !== 'CallExpression') continue;
      const callee = node['callee'] as Node | undefined;
      if (callee?.['type'] !== 'MemberExpression') continue;
      const object = callee['object'] as Node | undefined;
      const property = callee['property'] as Node | undefined;
      if (object?.['type'] !== 'Identifier' || object['value'] !== appName || property?.['type'] !== 'Identifier') continue;
      const callName = String(property['value']);
      if (!HONO_METHODS.includes(callName) && !HONO_MOUNTS.includes(callName)) continue;
      const start = (node['span'] as { start: number }).start;
      if (helper !== undefined && start >= helper.start && start <= helper.end) continue;
      const line = lineAt(bytes, start);
      const args = ((node['arguments'] as Node[] | undefined) ?? []).map((argument) => (argument['expression'] as Node | undefined) ?? argument);
      const pathIndex = callName === 'on' ? 1 : 0;
      const path = pathOf(args[pathIndex], constants, api);
      const child = args[1];
      const mounted = HONO_MOUNTS.includes(callName) && callName === 'route' && child?.['type'] === 'Identifier'
        ? mountedAppOf(root, source, String(child['value']))
        : undefined;
      if (app === 'api' && appName === 'app' && source === ROUTE_MODULE) {
        // The helper is the one way in: a registration on the API app beside it is refused, and a child it mounts is
        // still read through so the dead-route policy sees the same tree.
        found.push({ source, line, app, callName, methods: undefined, path: undefined, written: written(args[pathIndex]), writtenMethod: written(args[0]), handler: args.at(-1), outsideHelper: true });
        if (mounted !== undefined && path !== undefined) walk(mounted.file, mounted.name, joinPath(prefix, path), 'api');
        continue;
      }
      if (HONO_MOUNTS.includes(callName)) {
        if (mounted === undefined || path === undefined) {
          found.push({ source, line, app, callName, methods: undefined, path: undefined, written: written(args[pathIndex]), writtenMethod: written(args[0]), handler: child, unresolvedMount: true });
          continue;
        }
        walk(mounted.file, mounted.name, joinPath(prefix, path), app);
        continue;
      }
      const methods = callName === 'on' ? methodsOf(args[0]) : callName === 'all' ? ['*'] : [callName.toUpperCase()];
      found.push({ source, line, app, callName, methods, path: path === undefined ? undefined : joinPath(prefix, path), written: written(args[pathIndex]), writtenMethod: written(args[0]), handler: args.at(-1) });
    }
  };

  // The one helper: each `route(method, path, handler)` answers one path on the API app.
  const { ast, bytes } = parseModule(root, ROUTE_MODULE);
  const constants = constantsOf(root, ROUTE_MODULE);
  const written = (expression: Node | undefined): string => {
    const span = expression?.['span'] as { start: number; end: number } | undefined;
    if (span === undefined) return '<no path>';
    return reader.decode(bytes.subarray(Math.max(span.start - 1, 0), Math.max(span.end - 1, 0))).replaceAll('\n', ' ').trim();
  };
  for (const call of routeCallsOf(ast)) {
    const args = ((call['arguments'] as Node[] | undefined) ?? []).map((argument) => (argument['expression'] as Node | undefined) ?? argument);
    found.push({
      source: ROUTE_MODULE,
      line: lineAt(bytes, (call['span'] as { start: number }).start),
      app: 'api',
      callName: 'route',
      methods: methodsOf(args[0]),
      path: pathOf(args[1], constants, api),
      written: written(args[1]),
      writtenMethod: written(args[0]),
      handler: args.at(-1),
    });
  }
  walk(ROUTE_MODULE, 'app', '', 'api');
  walk(ROUTE_MODULE, 'homeApp', '', 'home');
  return found;
}

/**
 * Every route of the server's route table that section 8 does not keep: a route outside `/graphql` and the kept list is
 * refused even when its handler is a stub, because a second read surface is the thing the decision deletes. A route whose
 * path or method this check cannot read (a computed path, a variable) is refused too: an unreadable route is not a pass.
 * A route registered on the API app outside the one `route(...)` helper is refused the same way: the helper is what
 * makes every route readable. A child app mounted on either app is read through, with its mount prefix applied.
 */
export function routeViolations(root: string): ArchitectureViolation[] {
  const registrations = registrationsOf(root);
  const violations: ArchitectureViolation[] = [];
  if (!registrations.some((one) => one.callName === 'route')) {
    violations.push({ rule: 'graphql-only-reads', file: ROUTE_MODULE, line: 1, symbol: 'no route(...) registration is readable: the server\'s routes are registered through the one helper' });
  }
  for (const one of registrations) {
    if (one.outsideHelper) {
      violations.push({ rule: 'graphql-only-reads', file: one.source, line: one.line, symbol: `app.${one.callName}(...): a route registered outside the one route(...) helper` });
      continue;
    }
    if (one.unresolvedMount) {
      violations.push({ rule: 'graphql-only-reads', file: one.source, line: one.line, symbol: `${one.app === 'home' ? 'homeApp' : 'app'}.${one.callName}(...)${one.app === 'home' ? ' on the products home' : ''}: a mounted child app whose routes no rule reads` });
      continue;
    }
    const home = one.app === 'home';
    const kept = home ? ALLOWED_HOME_ROUTES : ALLOWED_ROUTES;
    if (one.path === undefined) {
      violations.push({
        rule: 'graphql-only-reads',
        file: one.source,
        line: one.line,
        symbol: home
          ? `homeApp.${one.callName}(${one.written}): not a literal path on the products home`
          : `${one.methods?.join(',') ?? '<computed method>'} ${one.written}: not a literal path`,
      });
      continue;
    }
    if (one.methods === undefined) {
      violations.push({
        rule: 'graphql-only-reads',
        file: one.source,
        line: one.line,
        symbol: home
          ? `homeApp.${one.callName}(...): not a literal method on the products home`
          : `${one.writtenMethod} ${one.path}: not a literal method`,
      });
      continue;
    }
    for (const method of one.methods) {
      if (kept.some((entry) => entry.path === one.path && (entry.method === '*' || entry.method === method))) continue;
      violations.push({ rule: 'graphql-only-reads', file: one.source, line: one.line, symbol: `${method} ${one.path}${home ? ' on the products home' : ''}` });
    }
  }
  return orderedViolations(violations);
}

/**
 * The addresses whose client is not the browser, each with the code that calls it. The list is a licence for a known
 * client, not a proof of use: a key added here without a client is a key no check reads.
 */
const PROGRAMMATIC_CLIENTS: ReadonlyMap<string, string> = new Map([
  ['products', 'scripts/build-binary.ts asks the built binary for the products it serves'],
  ['fill', 'test/fill-role-parent.test.ts starts a full fill in the acceptance scenario'],
  ['run', 'test/fill-selection.test.ts reads the run trace of a selected fill'],
  ['kindUsage', 'test/agent-usage-page.test.ts reads a run\'s spend per kind'],
  ['journal', 'test/removed-routes.test.ts reads the product\'s journal row'],
  ['refreshPlan', 'the refresh plan is a client command of decision 0036, with no caller in this repository yet'],
  ['logs', 'test/logs.test.ts reads the server\'s records through the log part'],
]);

export function deadHttpViolations(root: string): ArchitectureViolation[] {
  const api = apiRoutesOf(root);
  const found: ArchitectureViolation[] = [];
  const paths = new Set<string>();
  // Follow named handlers through the knowledge boundary and product methods. A visited set bounds recursion.
  const definitions = new Map<string, Node[]>();
  for (const source of [ROUTE_MODULE, 'src/server/knowledge.ts', 'src/knowledge/product.ts']) {
    if (!existsSync(absolutePathOf(root, source))) continue;
    const tree = parseModule(root, source).ast;
    for (const node of nodesOf(tree)) {
      if (!['KeyValueProperty', 'ClassMethod', 'FunctionDeclaration', 'VariableDeclarator'].includes(String(node['type']))) continue;
      const key = (node['key'] ?? node['identifier'] ?? node['id']) as Node | undefined;
      if (key?.['type'] !== 'Identifier') continue;
      const name = String(key['value']);
      definitions.set(name, [...(definitions.get(name) ?? []), node]);
    }
  }
  const containsGone = (node: Node | undefined, seen = new Set<string>()): boolean => {
    for (const part of nodesOf(node)) {
      if (part['type'] === 'KeyValueProperty') {
        const key = part['key'] as Node | undefined;
        const value = part['value'] as Node | undefined;
        if (key?.['type'] === 'Identifier' && key['value'] === 'status' && value?.['type'] === 'NumericLiteral' && value['value'] === 410) return true;
      }
      if (part['type'] === 'NewExpression' || part['type'] === 'CallExpression') {
        const callee = part['callee'] as Node | undefined;
        const args = ((part['arguments'] as Node[] | undefined) ?? []).map((arg) => (arg['expression'] as Node | undefined) ?? arg);
        if (callee?.['type'] === 'Identifier' && ['LoopRefusal', 'refused'].includes(String(callee['value'])) && args[0]?.['type'] === 'NumericLiteral' && args[0]['value'] === 410) return true;
      }
      if (part['type'] === 'Identifier' && node === part) {
        const name = String(part['value']);
        if (!seen.has(name)) {
          seen.add(name);
          if ((definitions.get(name) ?? []).some((definition) => containsGone(definition, seen))) return true;
        }
      }
      if (part['type'] !== 'CallExpression') continue;
      const callee = part['callee'] as Node | undefined;
      const object = callee?.['object'] as Node | undefined;
      const property = callee?.['property'] as Node | undefined;
      if (callee?.['type'] !== 'MemberExpression' || object?.['type'] !== 'Identifier' || !['knowledge', 'product'].includes(String(object['value'])) || property?.['type'] !== 'Identifier') continue;
      const name = String(property['value']);
      if (seen.has(name)) continue;
      seen.add(name);
      if ((definitions.get(name) ?? []).some((definition) => containsGone(definition, seen))) return true;
    }
    return false;
  };
  for (const one of registrationsOf(root)) {
    // A registration on the API app beside the helper is the read policy's finding; a child it mounts is read through
    // above, so its own routes are checked here like any other.
    if (one.outsideHelper) continue;
    if (one.unresolvedMount) {
      found.push({ rule: 'no-dead-http-routes', file: one.source, line: one.line, symbol: `unreadable mount ${one.callName}` });
      continue;
    }
    if (one.path === undefined) {
      found.push({ rule: 'no-dead-http-routes', file: one.source, line: one.line, symbol: `unreadable route on ${one.app === 'home' ? 'homeApp' : 'app'}` });
      continue;
    }
    paths.add(one.path);
    if (containsGone(one.handler)) found.push({ rule: 'no-dead-http-routes', file: one.source, line: one.line, symbol: `410 route ${one.path}` });
  }
  // A key is dead when the UI never calls it and no programmatic client is named for it: removing the last browser
  // call must fail the check rather than leave the address behind.
  const used = new Set<string>();
  for (const source of moduleSet(root, ['wiki/app/src']).modules) {
    if (source.includes('.test.')) continue;
    const tree = parseModule(root, source).ast;
    for (const node of nodesOf(tree)) {
      if (node['type'] === 'MemberExpression') {
        const object = node['object'] as Node | undefined;
        const property = node['property'] as Node | undefined;
        if (object?.['type'] === 'Identifier' && object['value'] === 'API' && property?.['type'] === 'Identifier') used.add(String(property['value']));
      }
      const texts: string[] = [];
      if (node['type'] === 'StringLiteral') texts.push(String(node['value']));
      if (node['type'] === 'TemplateLiteral') for (const quasi of (node['quasis'] as Node[] | undefined) ?? []) texts.push(String(quasi['cooked'] ?? quasi['raw'] ?? ''));
      for (const text of texts) for (const [key, path] of api) if (text === path || text.startsWith(`${path}?`)) used.add(key);
    }
  }
  for (const [key, path] of api) {
    if (!paths.has(path)) found.push({ rule: 'no-dead-http-routes', file: 'src/knowledge/addresses.ts', line: 1, symbol: `orphan ${key}: ${path}` });
    else if (!used.has(key) && !PROGRAMMATIC_CLIENTS.has(key)) found.push({ rule: 'no-dead-http-routes', file: 'src/knowledge/addresses.ts', line: 1, symbol: `unused client ${key}: ${path}` });
  }
  return orderedViolations(found);
}

/**
 * The servers that are surfaces of their own rather than a second product API: the product server, the store's
 * preparation owner, a fill unit's graph server, the wiki's own standalone serve, and the MCP server, whose HTTP
 * transport answers the Model Context Protocol and no product page or API of this server (decision 0036, ALX-3151).
 */
const INTERNAL_SERVERS = new Set(['src/server/http.ts', 'src/adapters/store-preparation-owner.ts', 'src/product-wiki/serve.ts', 'src/mcp/server.ts']);
export function singleHttpServerViolations(root: string): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  for (const file of moduleSet(root, ['src', 'scripts']).modules) {
    if (INTERNAL_SERVERS.has(file)) continue;
    const { ast, bytes } = parseModule(root, file);
    for (const node of nodesOf(ast)) {
      const callee = node['callee'] as Node | undefined;
      const object = callee?.['object'] as Node | undefined;
      const property = callee?.['property'] as Node | undefined;
      if (node['type'] === 'CallExpression' && callee?.['type'] === 'MemberExpression' && object?.['type'] === 'Identifier' && object['value'] === 'Bun' && property?.['type'] === 'Identifier' && property['value'] === 'serve') found.push({ rule: 'single-http-server', file, line: lineAt(bytes, (node['span'] as { start: number }).start), symbol: 'Bun.serve' });
    }
  }
  return orderedViolations(found);
}

/** The kinds the starter catalogue declares as data: every `catalog/<area>/<subgroup>/<kind>.yaml` whose name is dotted. */

/** The catalogue identifiers that are data in a GraphQL document. */
function catalogueNames(root: string): { kinds: Set<string>; graphql: Set<string>; generated: Set<string> } {
  const kinds = new Set<string>();
  const graphql = new Set<string>();
  const generated = new Set<string>();
  const catalogue = join(root, 'catalog');
  const visitDirectory = (folder: string, depth: number): void => {
    if (!existsSync(folder)) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory() && depth < 2) visitDirectory(path, depth + 1);
      if (!entry.isFile() || !entry.name.endsWith('.yaml') || depth !== 2) continue;
      const name = basename(entry.name, '.yaml');
      if (!name.includes('.')) continue;
      kinds.add(name);
      graphql.add(name);
      generated.add(kindTypeNameOf(name));
      generated.add(`all${typeNameOf(name)}`);
      generated.add(`all${typeNameOf(name)}Aggregate`);
      const keyEdges = (parseYaml(readFileSync(path, 'utf8')) as { 'key-edges'?: { role?: string; edge?: string }[] } | null)?.['key-edges'];
      for (const key of keyEdges ?? []) {
        if (typeof key.role === 'string') graphql.add(key.role);
        if (typeof key.edge === 'string') graphql.add(key.edge);
      }
    }
  };
  visitDirectory(catalogue, 0);
  const metadata = join(catalogue, 'catalog.yaml');
  if (existsSync(metadata)) {
    const declared = parseYaml(readFileSync(metadata, 'utf8')) as { edges?: { name: string }[]; 'semantic-bindings'?: Record<string, { edges?: Record<string, { kind: string }> }> };
    for (const edge of declared.edges ?? []) graphql.add(edge.name);
    for (const binding of Object.values(declared['semantic-bindings'] ?? {})) {
      for (const [role, edge] of Object.entries(binding.edges ?? {})) {
        graphql.add(role);
        graphql.add(edge.kind);
      }
    }
  }
  return { kinds, graphql, generated };
}

/** A substitution is represented by an inert name, leaving the surrounding static GraphQL available to parse. */
function graphqlLiteral(node: Node): { source: Source; document: DocumentNode } | undefined {
  const quasis = node['type'] === 'TemplateLiteral' ? node['quasis'] as Node[] : undefined;
  const text = quasis === undefined ? String(node['value']) : quasis.map(quasi => quasi['cooked']).join('MADARCH_SUBSTITUTION');
  const trimmed = text.trimStart();
  if (!trimmed.includes('{')) return undefined;
  const source = new Source(text);
  try {
    const document = parse(source);
    return document.definitions.every(definition => definition.kind === Kind.OPERATION_DEFINITION || definition.kind === Kind.FRAGMENT_DEFINITION)
      ? { source, document } : undefined;
  } catch {
    // A static selection can be interpolated into a document, for example a shared set of fields.
    const selection = new Source(`{${text}}`);
    if (trimmed.startsWith('{')) return undefined;
    try { return { source: selection, document: parse(selection) }; }
    catch { return undefined; }
  }
}

/** Every site that spells catalogue data in the page and API layers. */
export function kindNameViolations(root: string, modules: ModuleSet): ArchitectureViolation[] {
  const names = catalogueNames(root);
  const violations: ArchitectureViolation[] = [];
  for (const file of modules.modules) {
    const typescript = KIND_FREE_FOLDERS.some(folder => file.startsWith(`${folder}/`));
    if (!typescript && file !== 'src/graph/graphql-read.ts') continue;
    const { ast, bytes } = parseModule(root, file);
    const sites = new Map<string, number>();
    const add = (value: string, line: number, site: string): void => {
      const name = `${value} at ${site}`;
      const ordinal = (sites.get(name) ?? 0) + 1;
      sites.set(name, ordinal);
      violations.push({ rule: 'no-kind-names', file, line, symbol: `${name} #${ordinal}` });
    };
    for (const node of nodesOf(ast)) {
      if (node['type'] !== 'StringLiteral' && node['type'] !== 'TemplateLiteral') continue;
      const span = node['span'] as { start: number } | undefined;
      const line = span === undefined ? 1 : lineAt(bytes, span.start);
      const value = String(node['value']);
      if (typescript && names.kinds.has(value)) {
        add(value, line, 'TypeScript literal');
        continue;
      }
      const parsed = graphqlLiteral(node);
      if (parsed === undefined) continue;
      let operation = 'selection';
      const check = (value: string, start: number | undefined, site: string, allowed: Set<string>) => {
        if (start !== undefined && allowed.has(value)) add(value, line + getLocation(parsed.source, start).line - 1, `GraphQL ${operation} ${site}`);
      };
      visit(parsed.document, {
        OperationDefinition(definition) { operation = definition.name?.value ?? definition.operation; },
        FragmentDefinition(definition) { operation = definition.name.value; },
        Field(field) { check(field.name.value, field.name.loc?.start, 'field', names.generated); },
        NamedType(type) { check(type.name.value, type.loc?.start, 'type', names.generated); },
        StringValue(string, _key, parent, _path, ancestors) {
          const variable = [parent, ...ancestors].find(ancestor =>
            ancestor !== undefined && 'kind' in ancestor && ancestor.kind === Kind.VARIABLE_DEFINITION);
          if (variable !== undefined) {
            check(string.value, string.loc?.start, `default for $${variable.variable.name.value}`, names.graphql);
            return;
          }
          const argument = [...ancestors].reverse().find(ancestor => 'kind' in ancestor && ancestor.kind === Kind.ARGUMENT);
          const direct = parent !== undefined && 'kind' in parent && (parent.kind === Kind.ARGUMENT || parent.kind === Kind.OBJECT_FIELD) ? parent : undefined;
          const name = (direct ?? argument)?.name.value;
          if (name !== undefined && ['kind', 'kinds', 'edge', 'role', 'relation'].includes(name)) check(string.value, string.loc?.start, name, names.graphql);
        },
      });
    }
  }
  return orderedViolations(violations);
}
