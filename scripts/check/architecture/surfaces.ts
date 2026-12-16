/**
 * The structural surface gate of the one operation registry (ALX-3693, ALX-3698).
 *
 * One operation is one entry of `src/operations/`. It drives Commander, Hono,
 * OpenAPI, discovery and the plugin protocol.
 * Read registrations and discovery from the CLI and the product and attempt handlers.
 * The bound cases exercise the graph and plugin on their real transports.
 *
 * - each published operation has one route, OpenAPI entry and discovery record.
 *   Operations also have a command except the explicitly browser-only approvals.
 * - the operations a surface offers in one context are the operations the registry
 *   allows in that context, so a surface that forgets one, or invents one, fails;
 * - the required fields, the defaults and the machine error codes a surface states
 *   are the ones the operation's own Zod schemas state;
 * - the answers on the wire — a success body, a refusal and the discovery record —
 *   pass the operation's own output and error schemas, not a hand-written copy of them.
 *
 * What only the source can say is read from the syntax tree: the closed list of the
 * command line against the registry's groups, every route the server registers
 * against the registry and the short list of service addresses (health, the event
 * stream, static files, the wiki's rendering, the local daemon and the queue), and
 * the plugin protocol's lifecycle messages against the operations it carries.
 *
 * The gate replaces the two hand-kept ledgers it grew out of — `one-command-list` and
 * `graphql-only-reads` — and both of them are gone with it: a list a reader maintains
 * beside the code is a second description of the surfaces, and this rule reads the
 * surfaces themselves. The few things a list still names are named here, each with
 * the reason it stands outside the registry.
 *
 * Surface violations take no baseline. A new finding fails the check.
 */
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { parseSync } from '@swc/core';
import type { Command } from 'commander';
import type { Hono } from 'hono';
import { startAgentGraph, type AgentGraphSource } from '../../../src/fill/attempt-api.js';
import { createHandler, type ServerHandler } from '../../../src/server/http.js';
import { createHttpAccess, type ClassifiedHttpRoute } from '../../../src/server/browser-authorization.js';
import { createProductCommand, COMMANDS } from '../../../src/product/cli.js';
import { z } from 'zod';
import { fillCommands } from '../../../src/fill/commands/dispatch.js';
import type { FillCommandPort } from '../../../src/fill/commands/port.js';
import { operationError, type Operation, type OperationContext } from '../../../src/operations/contract.js';
import { operationPath } from '../../../src/operations/http-values.js';
import { describeOperation, operations } from '../../../src/operations/registry.js';
import { registrationsOf } from './read-surfaces.js';
import { absolutePathOf, moduleSet, repositoryRoot } from './sources.js';
import { byCodePoint } from '../../../src/model/order.js';
import { orderedViolations, type ArchitectureViolation } from './violation.js';

/** The rule this module states: one operation builds every surface, and nothing else does. */
export const SURFACE_RULE = 'one-operation-surface' as const;

// Published-only groups still have a help page when invoked from a fill attempt.

/** One address a surface answers. */
export interface SurfaceRoute {
  readonly method: string;
  readonly path: string;
}

// ADR 0031: these are the fixed addresses allowed to answer before a credential
// is checked. The rest of that surface is the sign-in entry's build assets.
const PRE_LOGIN_ROUTES = [
  'GET /healthz', 'GET /api/daemon', 'GET /login', 'POST /api/login', 'POST /api/auth/cli/exchange',
];
// ALX-4127 adds this entry for the local browser flow. It may be absent on
// revisions and installations that do not offer one-click sign-in.
const LOCAL_SIGN_IN_ROUTE = 'POST /api/auth/local';

export function authorizationRouteViolations(
  routes: readonly (SurfaceRoute & { readonly access?: ClassifiedHttpRoute['access'] })[],
  loginAssets: ReadonlySet<string>,
): ArchitectureViolation[] {
  const services = SERVICE_ROUTES.filter(route => route.access === 'pre-login').map(route => route.method + ' ' + route.path);
  const publicRoutes = new Set([...PRE_LOGIN_ROUTES, ...services, ...[...loginAssets].map(path => 'GET ' + path)]);
  const found: ArchitectureViolation[] = [];
  const preLogin = new Set<string>();
  for (const { method, path, access } of routes) {
    const key = method + ' ' + path;
    if (access === 'pre-login') {
      if (!publicRoutes.has(key) && key !== LOCAL_SIGN_IN_ROUTE) found.push(violationOf('src/server/browser-authorization.ts', 1, key + ' is outside the pre-login allowlist'));
      if (preLogin.has(key)) found.push(violationOf('src/server/browser-authorization.ts', 1, key + ' is on the pre-login surface twice'));
      preLogin.add(key);
    } else if (access !== 'authenticated') {
      found.push(violationOf('src/server/http.ts', 1, key + ' has no authorization classification'));
    } else if (publicRoutes.has(key) || key === LOCAL_SIGN_IN_ROUTE) {
      found.push(violationOf('src/server/http.ts', 1, key + ' shadows a pre-login route'));
    }
  }
  for (const key of publicRoutes) {
    if (!preLogin.has(key)) found.push(violationOf('src/server/browser-authorization.ts', 1, key + ' is missing from the pre-login surface'));
  }
  return orderedViolations(found);
}

/** One entry of the OpenAPI document, as the document states it. */
export interface OpenApiEntry {
  readonly method: string;
  readonly path: string;
  readonly operationId: string;
  /** The response statuses the document states, the success one among them. */
  readonly responses: readonly string[];
  /** The parameters the document states, with whether each is required. */
  readonly parameters: readonly { readonly name: string; readonly in: string; readonly required: boolean; readonly schema?: unknown }[];
  readonly bodySchema: unknown;
  /** Whether the document states the body as required. */
  readonly bodyRequired: boolean | undefined;
}

/** What one context's build of a service surface answered. */
export interface BuiltSurface {
  /** The routes the app registered, in registration order: the registry's routes and the one OpenAPI address. */
  readonly routes: readonly SurfaceRoute[];
  /** The OpenAPI document's entries, in the order the registry states them. */
  readonly openapi: readonly OpenApiEntry[];
  /** The discovery record: `data` of `GET /api/operations`, as the wire answered it. */
  readonly described: readonly Record<string, unknown>[];
  /** The single-operation discovery records, by operation id. */
  readonly describedOne: ReadonlyMap<string, Record<string, unknown>>;
}

/**
 * The commands the command line answers outside the registry, each with the reason.
 *
 * These are the product's own lifecycle, not its graph: they make a product, connect
 * its repositories, start and stop the server of a products home, read a run's trace
 * and upgrade the binary. A registry operation acts on a product through its API, so
 * a command that runs before a product or a daemon exists cannot be one.
 */
export const SERVICE_COMMANDS: readonly { readonly command: string; readonly why: string }[] = [
  { command: 'auth', why: 'exchanges and manages the CLI credential for a server installation' },
  { command: 'bootstrap', why: 'clones the code repositories a product names, before any server reads it' },
  { command: 'catalogue', why: 'writes the starter rules a product manifest does not declare, on disk' },
  { command: 'clone', why: 'clones a product from its remote into the products home' },
  { command: 'connect', why: 'pairs a new client with a person’s approval in the wiki and saves the issued delegated token' },
  { command: 'daemon-serve', why: 'the server process itself, started by the products home' },
  { command: 'init', why: 'makes a product folder and its manifests, before a product exists' },
  { command: 'login', why: 'issues a one-time sign-in code to the local installation operator' },
  { command: 'list', why: 'lists the products of the products home, before any one server' },
  { command: 'owner-name', why: 'configures the local installation owner profile in the prepared authorization store' },
  { command: 'remote', why: 'sets the Git remote of a product folder' },
  { command: 'rename', why: 'renames a product folder and its manifest' },
  { command: 'repo', why: 'connects, moves or clones a code repository of a product folder' },
  { command: 'reset', why: "starts a product's knowledge over, with the store closed" },
  { command: 'start', why: "starts the products home's one background server" },
  { command: 'status', why: 'reports that server: address, pid, uptime and products' },
  { command: 'stop', why: 'stops that server' },
  { command: 'trace', why: "reads a run's trace of the store's own records" },
  { command: 'upgrade', why: 'replaces the madarch binary' },
  { command: 'version', why: 'prints the version of the binary' },
];

/**
 * The addresses the server answers outside the registry, each with the reason.
 *
 * An address stands here when its answer is not an operation of the product graph:
 * the product's identity and status, the browser's event stream, the wiki's pages and
 * their files, the renderer, the daemon's own proof, the store's model/views/sources
 * commands and GraphQL (the page templates of decision 0036). Everything else is an
 * operation, or it is not answered at all.
 */
export const SERVICE_ROUTES: readonly (SurfaceRoute & { readonly why: string; readonly access?: 'pre-login' })[] = [
  { method: 'POST', path: '/api/pairing/requests', access: 'pre-login', why: 'requests a person’s approval for a new client' },
  { method: 'POST', path: '/api/pairing/claim', access: 'pre-login', why: 'exchanges a pairing wait token for an approved delegated token' },
  { method: 'POST', path: '/graphql', why: 'the page templates of decision 0036 are composed through GraphQL' },
  { method: 'GET', path: '/graphql/schema', why: 'the schema the page templates are composed against' },
  { method: 'GET', path: '/render/diagram', why: 'a diagram the reader asks for, built from the graph read layer' },
  { method: 'GET', path: '/api/events', why: "the browser's event stream" },
  { method: 'GET', path: '/api/product', why: "the product's identity" },
  { method: 'GET', path: '/api/products', why: 'the products the server answers for' },
  { method: 'GET', path: '/api/status', why: "the server's status" },
  { method: 'GET', path: '/api/source', why: "a source file's text, read for the reader's page" },
  { method: 'GET', path: '/api/kind-usage', why: "a run's spend per kind, read from the trace" },
  { method: 'GET', path: '/api/run', why: "a fill run's row, read from the store's own records" },
  { method: 'GET', path: '/api/logs', why: 'the logs madarch keeps, one page at a time' },
  { method: 'GET', path: '/api/problems', why: "the problems the reader's page lists" },
  { method: 'GET', path: '/api/sources', why: 'the source repositories the product reads' },
  { method: 'GET', path: '/api/agents', why: 'the agents the reader may choose' },
  { method: 'POST', path: '/api/agent', why: "the reader's chosen agent" },
  { method: 'GET', path: '/api/agent-choices', why: 'the agent choices of the settings page' },
  { method: 'POST', path: '/api/model-role', why: 'the model role a run uses' },
  { method: 'GET', path: '/api/settings', why: "the reader's settings" },
  { method: 'POST', path: '/api/settings', why: "the reader's settings" },
  { method: 'GET', path: '/api/product-settings', why: "the product's settings" },
  { method: 'POST', path: '/api/product-settings', why: "the product's settings" },
  { method: 'GET', path: '/api/journal', why: "the product's journal row" },
  { method: 'GET', path: '/api/refresh-plan', why: 'the refresh plan of decision 0036' },
  { method: 'GET', path: '/api/reset', why: "the start-over command of the reader's page" },
  { method: 'POST', path: '/api/reset', why: "the start-over command of the reader's page" },
  { method: 'GET', path: '/api/graph-verdicts', why: 'the graph verdicts the reader answers' },
  { method: 'POST', path: '/api/graph-verdicts', why: 'the graph verdicts the reader answers' },
  { method: 'POST', path: '/api/start-fresh', why: "the start-fresh command of the reader's page" },
  { method: 'POST', path: '/api/problem-dismiss', why: "dismissing a problem of the reader's page" },
  { method: 'POST', path: '/api/problem-task', why: "a problem's task, written to the tracker" },
  { method: 'POST', path: '/models', why: "the store's model command" },
  { method: 'POST', path: '/views', why: "the store's view command" },
  { method: 'GET', path: '/sources', why: "the store's source rename and list commands" },
  { method: 'POST', path: '/sources', why: "the store's source rename and list commands" },
];

/**
 * The addresses the products home answers: the page that opens a product, the app's
 * own files, the products its selector offers, the process's own proof and daemon
 * status, and each product's wiki under `/products/<folder>/`.
 */
export const HOME_ROUTES: readonly (SurfaceRoute & { readonly why: string })[] = [
  { method: 'ALL', path: '/', why: "the home's page" },
  { method: 'ALL', path: '/assets', why: "the home app's built files" },
  { method: 'ALL', path: '/assets/*', why: "the home app's built files" },
  { method: 'ALL', path: '/fonts/*', why: "the home app's fonts" },
  { method: 'GET', path: '/api/products', why: 'the products the home offers' },
  { method: 'ALL', path: '/products/:product', why: "one product's wiki" },
  { method: 'ALL', path: '/products/:product/*', why: "one product's wiki" },
];

/**
 * The plugin protocol's lifecycle messages: the transport between the host and the
 * plugin, which the registry does not carry (decision 0035, and the contract of
 * ALX-3716). Every other message the plugin exchanges is an operation of the registry
 * — `graph.ownFacts`, `file.read`, `facts.apply` and the rest — and the stdio adapter
 * dispatches it through the one dispatcher.
 */
export const LIFECYCLE_MESSAGES: readonly string[] = [
  'introduce', 'unit', 'read', 'planOutput', 'pause', 'resume', 'stop',
  'agent.run', 'heartbeat', 'progress', 'error', 'cancel',
];

/** The permissions of each context the surfaces answer, as the product builds them. */
export interface ScopePermission {
  readonly audience: OperationContext['audience'];
  readonly permissions: readonly OperationContext['permissions'][number][];
}

/**
 * The scopes the gate builds, one per surface, with the permissions the product
 * grants them. `scopePermissionViolations` holds these to the literals of the modules
 * that build them, so a permission the product changes is a permission this gate reads.
 */
export const SCOPES: readonly ScopePermission[] = [
  { audience: 'published', permissions: ['read', 'discover', 'author', 'work', 'fill', 'access'] },
  { audience: 'attempt', permissions: ['discover', 'read', 'submit'] },
  { audience: 'plugin', permissions: ['discover', 'plugin-read', 'plugin-write'] },
  { audience: 'local', permissions: ['local', 'discover'] },
];

/** Fixture grants cover all six unit commands and use the real definition builder. */
const attemptPort: FillCommandPort = {
  contract: {
    dictionary: [],
    vertex: [{ name: 'example', table: 'example', capability: 'fixture', key: ['name'], fields: [{ name: 'name', type: 'text' }] }],
    edge: [{ name: 'example-link', capability: 'fixture', from: ['example'], to: ['example'], fields: [], repeats: false,
      labels: { en: { out: 'links', in: 'linked by' }, ru: { out: 'links', in: 'linked by' } }, cardinality: { from: 'many', to: 'many' } }],
  },
  revision: 'gate',
  primary: { kind: 'example', fields: ['name'] },
  relations: [{ kind: 'example-link', fields: [] }],
  canRetract: true,
  canAsk: true,
  async execute() { throw new Error('No writes are issued by the structural gate.'); },
};

export function publishedScope(read?: OperationContext['read']): OperationContext {
  return { audience: 'published', permissions: [...SCOPES[0]!.permissions], ...(read === undefined ? {} : { read }) };
}

export function attemptScope(run = 'gate-run', unit = 'gate-unit'): OperationContext {
  return {
    audience: 'attempt', permissions: [...SCOPES[1]!.permissions],
    attempt: { run, unit, commands: fillCommands(attemptPort) },
  };
}

/** The plugin scope of one active unit, as the host builds it (src/plugin/host.ts). */
export function pluginScope(unitId = 'gate-unit'): OperationContext {
  return {
    audience: 'plugin', permissions: [...SCOPES[2]!.permissions],
    plugin: { unitId, active: () => true, finalReconciliation: false },
  };
}

// ---- the pure checks, over data the caller supplies ----------------------------------------------

/** The operations of a registry a context allows: the same predicate the dispatcher uses. */
export function visibleOf(entries: readonly Operation[], scope: OperationContext): readonly Operation[] {
  return entries.filter((entry) => entry.allowed(scope));
}

const violationOf = (file: string, line: number, symbol: string): ArchitectureViolation => ({ rule: SURFACE_RULE, file, line, symbol });

/** The canonical form of a value: object keys in code point order, so two records of one shape compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
}

const same = (left: unknown, right: unknown): boolean => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

const browserAccessOperations = new Map<string, SurfaceRoute>([
  ['access.pairing.list', { method: 'GET', path: '/api/pairing-requests' }],
  ['access.pairing.approve', { method: 'POST', path: '/api/pairing-requests/:id' }],
  ['access.pairing.reject', { method: 'POST', path: '/api/pairing-requests/:id/reject' }],
]);

/** What an entry of the registry must be to build one surface, and no more than one. */
export function registryTableViolations(entries: readonly Operation[]): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/operations/registry.ts';
  const ids = new Set<string>();
  const commands = new Map<string, string>();
  const routes = new Map<string, string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) found.push(violationOf(file, 1, `the operation id ${entry.id} is registered twice`));
    ids.add(entry.id);
    if (entry.command !== undefined) {
      // The invocation, not the word: `describe` lists the contract and `describe <operationId>` describes one
      // operation, and the command line tells them apart by the argument they take.
      const command = entry.command.join(' ') + (entry.argument === undefined ? '' : ` <${entry.argument.name}>`);
      const held = commands.get(command);
      if (held !== undefined) found.push(violationOf(file, 1, `the command "${command}" answers both ${held} and ${entry.id}`));
      commands.set(command, entry.id);
      if (entry.command.length === 0) found.push(violationOf(file, 1, `${entry.id} names an empty command`));
    }
    const browserRoute = browserAccessOperations.get(entry.id);
    if (browserRoute !== undefined) {
      if (entry.command !== undefined || entry.stdio !== undefined || entry.delegation !== undefined ||
          entry.permission !== 'access' || !same(entry.audiences, ['published']) ||
          entry.method !== browserRoute.method || entry.path !== browserRoute.path) {
        found.push(violationOf(file, 1, `${entry.id} must use its person-only HTTP route`));
      }
    } else if ((entry.method !== undefined || entry.path !== undefined) &&
        (entry.method === undefined || entry.path === undefined || entry.command === undefined)) {
      found.push(violationOf(file, 1, `${entry.id} must declare one HTTP method, path and command`));
    }
    if (entry.command !== undefined && !entry.audiences.includes('local') && entry.method === undefined) {
      found.push(violationOf(file, 1, `${entry.id} has a command and no HTTP route`));
    }
    if (entry.method !== undefined && entry.path !== undefined) {
      const route = `${entry.method} ${entry.path}`;
      const held = routes.get(route);
      if (held !== undefined) found.push(violationOf(file, 1, `the route ${route} answers both ${held} and ${entry.id}`));
      routes.set(route, entry.id);
    }
    if (entry.command === undefined && entry.method === undefined && entry.stdio === undefined) {
      found.push(violationOf(file, 1, `${entry.id} has no surface: an operation has a command, a route or a stdio message`));
    }
    if (entry.help.trim() === '' || entry.example.trim() === '') {
      found.push(violationOf(file, 1, `${entry.id} has an empty help text or example, and describe states both`));
    }
    if (entry.method !== undefined && !['GET', 'POST', 'PATCH', 'DELETE'].includes(entry.method)) {
      found.push(violationOf(file, 1, `${entry.id} names the HTTP method ${entry.method}`));
    }
    if (entry.successStatus !== undefined && ![201, 202].includes(entry.successStatus)) {
      found.push(violationOf(file, 1, `${entry.id} answers the success status ${String(entry.successStatus)}`));
    }
    // A plugin message is dispatched over stdio and nowhere else: two transports of one operation would be two
    // contracts to keep in step.
    if (entry.stdio !== undefined) {
      if (!entry.audiences.includes('plugin')) found.push(violationOf(file, 1, `${entry.id} carries stdio and its audiences do not name the plugin`));
      // Discovery answers on every transport that can ask what the contract is — a plugin over stdio, a caller over
      // HTTP — because it carries no product answer of its own. Every applied operation has one transport.
      if (entry.method !== undefined && entry.permission !== 'discover') {
        found.push(violationOf(file, 1, `${entry.id} is a plugin message and an HTTP route at once`));
      }
    }
    // The error schema is one schema for every operation: `operationError` is what the dispatcher validates a refusal
    // with, so an operation that states another shape states a shape nothing checks.
    if (entry.error !== operationError) found.push(violationOf(file, 1, `${entry.id} states an error schema other than the one operation error`));
    if (!entry.errors.includes('OPERATION_UNAVAILABLE')) {
      found.push(violationOf(file, 1, `${entry.id} declares no OPERATION_UNAVAILABLE code, and the dispatcher refuses with it`));
    }
    // An input a command line cannot name and cannot read from stdin is an input no CLI caller supplies.
    if (entry.command !== undefined && entry.stdin !== true && entry.stdinText === undefined && entry.fileArgument === undefined) {
      const schema = z.toJSONSchema(entry.input, { io: 'input' }) as { required?: string[] };
      const top = (value: { readonly name: string; readonly path?: readonly (string | number)[] } | undefined): string | undefined =>
        value === undefined ? undefined : String(value.path?.[0] ?? value.name);
      const reachable = new Set([top(entry.argument), top(entry.trailingArgument), ...(entry.options ?? []).map(top)].filter((name): name is string => name !== undefined));
      const missing = (schema.required ?? []).filter((field) => !reachable.has(field));
      if (missing.length > 0) {
        found.push(violationOf(file, 1, `${entry.id} requires ${missing.join(', ')}, and its command has no argument, option, file or stdin for it`));
      }
    }
  }
  return orderedViolations(found);
}

/** Detect an audience regression even when every generated surface agrees with the registry. */
export function attemptReadAudienceViolations(entries: readonly Operation[]): ArchitectureViolation[] {
  const findings: ArchitectureViolation[] = [];
  const file = 'src/operations/registry.ts';
  for (const id of ['graph.schema', 'graph.search', 'graph.show', 'graph.text']) {
    const entry = entries.find(operation => operation.id === id);
    if (entry?.audiences.includes('attempt')) findings.push(violationOf(file, 1, `${id} must not be offered to a fill attempt`));
  }
  for (const id of ['operations.list', 'operations.describe']) {
    const entry = entries.find(operation => operation.id === id);
    if (entry?.permission !== 'discover' || !entry.audiences.includes('attempt')) {
      findings.push(violationOf(file, 1, `${id} must describe the operations available to the fill attempt`));
    }
  }
  for (const entry of entries) {
    if (entry.audiences.includes('attempt') &&
        (/^fill[.]unit[.]/u.test(entry.id) || entry.permission === 'submit') &&
        !['fill.unit.open-question', 'fill.unit.report-problem', 'attempt.submit'].includes(entry.id)) {
      findings.push(violationOf(file, 1, entry.id + ' must not submit facts or finalize a fill attempt'));
    }
  }
  const submit = entries.find(entry => entry.id === 'attempt.submit');
  if (submit?.permission !== 'submit' || !same(submit.audiences, ['attempt']) || !same(submit.command ?? [], ['submit']) ||
      submit.method !== 'POST' || !submit.stdin || !submit.rawStdin) {
    findings.push(violationOf(file, 1, 'attempt.submit must be the attempt-only POST submission command and read its JSON from stdin'));
  }
  for (const id of ['attempt.ls', 'attempt.cat', 'attempt.grep', 'attempt.show']) {
    const entry = entries.find(operation => operation.id === id);
    if (entry?.permission !== 'read' || !same(entry.audiences, ['attempt'])) {
      findings.push(violationOf(file, 1, `${id} must be a read operation exclusive to fill attempts`));
    }
  }
  return findings;
}

/** The routes the registry allows in one context, in registry order. */
export function expectedRoutes(entries: readonly Operation[], scope: OperationContext): SurfaceRoute[] {
  return visibleOf(entries, scope)
    .filter((entry): entry is Operation & { method: string; path: string } => entry.method !== undefined && entry.path !== undefined)
    .map((entry) => ({ method: entry.method, path: entry.path }));
}

/**
 * One operation, one route: the app the product builds from the registry answers
 * exactly the registry's routes in this context and the one OpenAPI address. A route
 * beside them is a second surface, and a missing one is a surface that forgot an
 * operation.
 */
export function builtRouteViolations(entries: readonly Operation[], scope: OperationContext, built: BuiltSurface): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = scope.audience === 'attempt' ? 'src/fill/attempt-api.ts' : 'src/server/http.ts';
  const keyOf = (route: SurfaceRoute) => `${route.method} ${route.path}`;
  const expectedKeys = new Set([...expectedRoutes(entries, scope).map(keyOf), 'GET /api/openapi.json']);
  const allowed = new Set(scope.audience === 'published' ? SERVICE_ROUTES.filter(route => route.access !== 'pre-login').map(keyOf) : []);
  const answered = new Map<string, number>();
  for (const route of built.routes) {
    const key = keyOf(route);
    answered.set(key, (answered.get(key) ?? 0) + 1);
  }
  for (const key of expectedKeys) {
    if (!answered.has(key)) found.push(violationOf(file, 1, `the ${scope.audience} app answers no ${key}`));
  }
  for (const [key, count] of answered) {
    if (count > 1) found.push(violationOf(file, 1, `the ${scope.audience} app registers ${key} ${count} times`));
    if (!expectedKeys.has(key) && !allowed.has(key)) {
      found.push(violationOf(file, 1, `the ${scope.audience} app answers ${key}, and the registry allows no such route`));
    }
  }
  return found;
}

/**
 * The OpenAPI document states the same operations as the registry, with the same
 * method and address: an entry the document invents is a client's second contract.
 */
export function openApiViolations(entries: readonly Operation[], scope: OperationContext, built: BuiltSurface): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/server/operations.ts';
  const expected = expectedRoutes(entries, scope);
  const templated = (path: string): string => operationPath(path, (name) => `{${name}}`);
  const stated = new Map(built.openapi.map((entry) => [`${entry.method} ${entry.path}`, entry.operationId]));
  for (const route of expected) {
    const key = `${route.method.toLowerCase()} ${templated(route.path)}`;
    if (!stated.has(key)) found.push(violationOf(file, 1, `the OpenAPI document has no ${key}`));
  }
  for (const entry of built.openapi) {
    const operation = entries.find((candidate) => candidate.id === entry.operationId);
    if (operation === undefined) {
      found.push(violationOf(file, 1, `the OpenAPI document names ${entry.operationId}, which the registry does not hold`));
      continue;
    }
    if (operation.method === undefined || operation.path === undefined) {
      found.push(violationOf(file, 1, `the OpenAPI document states ${entry.operationId} as a route, and the operation has none`));
      continue;
    }
    if (`${operation.method.toLowerCase()} ${templated(operation.path)}` !== `${entry.method} ${entry.path}`) {
      found.push(violationOf(file, 1, `the OpenAPI entry ${entry.operationId} states ${entry.method} ${entry.path} and the operation is ${operation.method} ${templated(operation.path)}`));
    }
    if (!expected.some((route) => route.method === operation.method && route.path === operation.path)) {
      found.push(violationOf(file, 1, `the OpenAPI document states ${entry.operationId}, which the ${scope.audience} context does not allow`));
    }
    const schema = operation.inputDescription(scope) as { required?: string[]; properties?: Record<string, unknown> };
    const parameters: OpenApiEntry['parameters'][number][] = [];
    operationPath(operation.path, name => {
      parameters.push({ name, in: 'path', required: true, schema: schema.properties?.[name] ?? { type: 'string', minLength: 1 } });
      return name;
    });
    const nonPath = Object.entries(schema.properties ?? {}).filter(([name]) => !parameters.some(parameter => parameter.name === name));
    const required = schema.required?.filter(name => nonPath.some(([key]) => key === name));
    if (operation.method === 'GET') {
      for (const [name, property] of nonPath) parameters.push({ name, in: 'query', required: required?.includes(name) ?? false, schema: property });
    }
    const ordered = (items: typeof entry.parameters) => [...items].sort((a, b) =>
      byCodePoint(`${a.in}:${a.name}`, `${b.in}:${b.name}`));
    if (!same(ordered(entry.parameters), ordered(parameters))) {
      found.push(violationOf(file, 1, `the OpenAPI parameters of ${entry.operationId} differ from the operation input`));
    }
    const expectsBody = operation.method !== 'GET' && (operation.method !== 'DELETE' || nonPath.length > 0);
    const body = !expectsBody ? undefined : schema.properties === undefined ? schema : {
      ...schema, properties: Object.fromEntries(nonPath), ...(required === undefined ? {} : { required }),
    };
    const bodyRequired = expectsBody
      ? operation.method !== 'DELETE' && (operation.permission !== 'fill' || !!required?.length || schema.properties === undefined)
      : undefined;
    if (!same(entry.bodySchema, body) || entry.bodyRequired !== bodyRequired) {
      found.push(violationOf(file, 1, `the OpenAPI body of ${entry.operationId} differs from the operation input`));
    }
    const success = String(operation.successStatus ?? 200);
    if (!entry.responses.includes(success)) found.push(violationOf(file, 1, `the OpenAPI entry ${entry.operationId} states no ${success} success response`));
    if (!entry.responses.includes('default')) found.push(violationOf(file, 1, `the OpenAPI entry ${entry.operationId} states no default refusal response`));
  }
  return found;
}

/**
 * The discovery record states every operation of the context, exactly as the
 * registry describes it: its id, command, route, help, permission, the required
 * fields and defaults of its input, and the codes its refusal may carry.
 */
export function describeViolations(entries: readonly Operation[], scope: OperationContext, built: BuiltSurface): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/operations/registry.ts';
  const expected = visibleOf(entries, scope);
  if (built.described.length !== expected.length) {
    found.push(violationOf(file, 1, `the ${scope.audience} discovery record lists ${built.described.length} operations, and the registry allows ${expected.length}`));
  }
  for (const entry of expected) {
    const matches = built.described.filter(record => record?.['id'] === entry.id);
    const [stated] = matches;
    if (matches.length > 1) {
      found.push(violationOf(file, 1, `the ${scope.audience} discovery record lists ${entry.id} ${matches.length} times`));
    }
    if (stated === undefined) {
      found.push(violationOf(file, 1, `the ${scope.audience} discovery record does not list ${entry.id}`));
      continue;
    }
    const wanted = JSON.parse(JSON.stringify(describeOperation(entry, scope))) as Record<string, unknown>;
    if (!same(stated, wanted)) {
      found.push(violationOf(file, 1, `the discovery record of ${entry.id} differs from the operation: ${firstDifference(stated, wanted)}`));
    }
    const one = built.describedOne.get(entry.id);
    if (one === undefined) found.push(violationOf(file, 1, `describe answers no record for ${entry.id}`));
    else if (!same(one, wanted)) found.push(violationOf(file, 1, `the single record of ${entry.id} differs from the list's`));
    // The record's input is the operation's own Zod schema, and its output and error are the schemas the dispatcher
    // validates the wire answer with.
    const input = JSON.parse(JSON.stringify(entry.inputDescription(scope))) as Record<string, unknown>;
    if (!same(stated['input'] ?? {}, input)) found.push(violationOf(file, 1, `the record of ${entry.id} states an input other than its schema`));
    if (!same(stated['output'], JSON.parse(JSON.stringify(z.toJSONSchema(entry.output))))) {
      found.push(violationOf(file, 1, `the record of ${entry.id} states an output other than its schema`));
    }
    if (!same(stated['error'], JSON.parse(JSON.stringify(z.toJSONSchema(operationError))))) {
      found.push(violationOf(file, 1, `the record of ${entry.id} states an error other than the one operation error`));
    }
    if (!same(stated['errors'], [...entry.errors])) {
      found.push(violationOf(file, 1, `the record of ${entry.id} states machine codes other than the operation's`));
    }
  }
  for (const stated of built.described) {
    if (expected.some((entry) => entry.id === stated?.['id'])) continue;
    found.push(violationOf(file, 1, `the ${scope.audience} discovery record lists ${String(stated?.['id'])}, which the registry does not allow in this context`));
  }
  return found;
}

/** The first place two records differ, for a message a reader acts on. */
function firstDifference(left: unknown, right: unknown, path = ''): string {
  if (same(left, right)) return 'no difference';
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return `${path === '' ? 'the record' : path} is ${JSON.stringify(left)} and should be ${JSON.stringify(right)}`;
  }
  const keys = new Set([...Object.keys(left as Record<string, unknown>), ...Object.keys(right as Record<string, unknown>)]);
  for (const key of [...keys].sort()) {
    const a = (left as Record<string, unknown>)[key];
    const b = (right as Record<string, unknown>)[key];
    if (!same(a, b)) return firstDifference(a, b, path === '' ? key : `${path}.${key}`);
  }
  return path === '' ? 'the record' : path;
}

/**
 * The Commander tree the product builds from the registry answers exactly the
 * registry's commands in this context — the commands the audience allows, and the
 * local operator commands the published line offers — and no other command.
 */
export function builtCommandViolations(entries: readonly Operation[], leaves: readonly (readonly string[])[], audience: 'published' | 'attempt'): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/product/graph-cli.ts';
  // One Commander command per command word: `describe` and `describe <operationId>` share the word, and the builder
  // makes one leaf of it — the variants are told apart by the argument at dispatch.
  const expected = [...new Set(entries
    .filter((entry) => entry.command !== undefined && (entry.audiences.includes(audience) || audience === 'published' && entry.audiences.includes('local')))
    .map((entry) => entry.command!.join(' ')))];
  const built = leaves.map((leaf) => leaf.join(' '));
  for (const command of expected) if (!built.includes(command)) found.push(violationOf(file, 1, `the ${audience} command line answers no "${command}"`));
  // Installation credentials are CLI lifecycle commands. A fill attempt has its own credential and no sign-in commands.
  const serviceLeaves = audience === 'published' ? ['auth login', 'auth logout', 'auth status'] : [];
  for (const command of built) if (!expected.includes(command) && !serviceLeaves.includes(command) && !SERVICE_COMMANDS.some(service => service.command === command)) found.push(violationOf(file, 1, `the ${audience} command line answers "${command}", and the registry allows no such command`));
  for (const entry of entries) {
    if (entry.command === undefined || !built.includes(entry.command.join(' '))) continue;
    const command = entry.command.join(' ');
    if (entry.audiences.includes(audience)) {
      if (entry.method === undefined || entry.path === undefined) {
        found.push(violationOf(file, 1, `"${command}" has no authenticated ${audience} route`));
      }
    } else if (audience === 'published' && entry.audiences.includes('local') && entry.permission !== 'local') {
      found.push(violationOf(file, 1, `"${command}" declares no local operator permission`));
    }
  }
  const counts = new Map<string, number>();
  for (const command of built) counts.set(command, (counts.get(command) ?? 0) + 1);
  for (const [command, count] of counts) if (count > 1) found.push(violationOf(file, 1, `the ${audience} command line answers "${command}" ${count} times`));
  return found;
}

/** A Commander registration the source spells: a name the code states, or a name a variable holds. */
export interface CommanderRegistration {
  readonly call: 'command' | 'addCommand' | 'alias' | 'aliases';
  /** The first argument's literal, or the variable's name when the code passes one. */
  readonly name: string | undefined;
  readonly line: number;
}

/** The command line, as its module states it. */
export interface CommandSource {
  readonly file: string;
  /** The keys of `COMMANDS`, in source order. */
  readonly commands: readonly string[];
  readonly registrations: readonly CommanderRegistration[];
  /** The words a comparison of the first argument dispatches, before the registry. */
  readonly dispatched: readonly { readonly word: string; readonly line: number }[];
  /** Whether the set of groups a native command comes from is built out of the registry. */
  readonly groupsFromRegistry: boolean;
}

/** The command line's closed list: the registry's groups and the product's own lifecycle, and nothing else. */
export function commandSourceViolations(source: CommandSource, registryGroups: readonly string[]): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const allowed = new Set([...registryGroups, ...SERVICE_COMMANDS.map((entry) => entry.command)]);
  for (const command of source.commands) {
    if (!allowed.has(command)) found.push(violationOf(source.file, 1, `the command line answers "${command}", which is neither a registry group nor a service command`));
  }
  for (const group of registryGroups) {
    if (!source.commands.includes(group)) found.push(violationOf(source.file, 1, `the registry's group "${group}" has no command on the command line`));
  }
  for (const service of SERVICE_COMMANDS) {
    if (!source.commands.includes(service.command)) found.push(violationOf(source.file, 1, `"${service.command}" is named a service command and the command line does not answer it`));
  }
  for (const registration of source.registrations) {
    if (registration.name === undefined) continue;
    if (registration.call === 'alias' || registration.call === 'aliases') {
      found.push(violationOf(source.file, registration.line, `the command "${registration.name}" has an alias, and a command has one name`));
      continue;
    }
    if (!allowed.has(registration.name)) {
      found.push(violationOf(source.file, registration.line, `the Commander tree registers "${registration.name}", which is neither a registry group nor a service command`));
    }
  }
  for (const dispatched of source.dispatched) {
    if (!allowed.has(dispatched.word)) found.push(violationOf(source.file, dispatched.line, `the command line dispatches "${dispatched.word}" before the registry`));
  }
  return orderedViolations(found);
}

/** One route the server's source registers. */
export interface SourceRoute {
  readonly file: string;
  readonly line: number;
  readonly app: 'api' | 'home';
  /** The call's own name: `route`, `get`, `all`, `on`, `mount`. */
  readonly call: string;
  readonly methods: readonly string[];
  readonly path: string | undefined;
  /** The address as written, for a message. */
  readonly written: string;
  /** A registration on the API app beside the one helper, which the gate refuses. */
  readonly outsideHelper?: boolean;
  /** A mounted child app whose routes no rule reads. */
  readonly unresolved?: boolean;
}

/** The routes the source registers: the registry's routes and the named service addresses, and nothing else. */
export function routeSourceViolations(
  source: readonly SourceRoute[],
  operationRoutes: readonly SurfaceRoute[],
  serviceRoutes: readonly SurfaceRoute[] = SERVICE_ROUTES.filter(route => route.access !== 'pre-login'),
  homeRoutes: readonly SurfaceRoute[] = HOME_ROUTES,
): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const kept = (routes: readonly SurfaceRoute[], app: 'api' | 'home'): readonly SurfaceRoute[] => (app === 'home' ? homeRoutes : routes);
  // The call as a reader names it: `app.get(/api/page)`, with the app that registered it.
  const call = (route: SourceRoute): string => `${route.app === 'home' ? 'homeApp' : 'app'}.${route.call}(${route.written})`;
  for (const route of source) {
    if (route.outsideHelper === true) {
      found.push(violationOf(route.file, route.line, `the ${call(route)} route is registered beside the one route(...) helper`));
      continue;
    }
    if (route.unresolved === true) {
      found.push(violationOf(route.file, route.line, `the ${call(route)} mount carries routes no rule reads`));
      continue;
    }
    if (route.path === undefined) {
      found.push(violationOf(route.file, route.line, `the ${call(route)} route is not a literal path`));
      continue;
    }
    if (route.methods.length === 0) {
      found.push(violationOf(route.file, route.line, `the ${call(route)} route states no method this check can read`));
      continue;
    }
    const allowed = kept(serviceRoutes, route.app);
    for (const method of route.methods) {
      if (allowed.some((entry) => entry.path === route.path && entry.method === method)) continue;
      const twin = operationRoutes.find((entry) => entry.path === route.path && entry.method === method);
      if (twin !== undefined) {
        found.push(violationOf(route.file, route.line, `the route ${method} ${route.path} is registered by hand and by the registry`));
        continue;
      }
      found.push(violationOf(route.file, route.line, `the route ${method} ${route.path} is neither a registry route nor a named service address`));
    }
  }
  return orderedViolations(found);
}

/** The plugin protocol, as its modules state it. */
export interface PluginSource {
  readonly protocolFile: string;
  readonly protocolMethods: readonly { readonly method: string; readonly line: number }[];
  /** The applied methods `src/plugin/stdio-operations.ts` adds by name, if any. */
  readonly manualMethods: readonly { readonly method: string; readonly line: number; readonly file?: string }[];
  readonly parserFile: string;
  readonly parserSites: readonly { readonly what: string; readonly line: number }[];
  /** Whether the adapter's applied methods are the registry's stdio operations, and no name of its own. */
  readonly registersFromRegistry: boolean;
}

/**
 * The plugin surface: the stdio adapter carries the registry's stdio operations
 * and nothing else, the protocol's own messages are the lifecycle list, and the
 * plugin's local commands are Commander commands of the registry rather than a
 * parser of their own.
 */
export function pluginSurfaceViolations(
  entries: readonly Operation[],
  source: PluginSource,
  announced: readonly string[] = [],
  visible: readonly string[] = [],
): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/plugin/stdio-operations.ts';
  const registryStdio = entries.filter((entry) => entry.stdio !== undefined).map((entry) => entry.id);
  const allowed = new Set([...registryStdio, ...LIFECYCLE_MESSAGES]);
  if (!source.registersFromRegistry) {
    found.push(violationOf('src/plugin/host.ts', 1, 'the stdio adapter does not build its applied methods from the registry\'s stdio operations'));
  }
  for (const id of announced) {
    if (!visible.includes(id)) found.push(violationOf(file, 1, `the stdio adapter announces ${id}, which the registry does not allow in a plugin context`));
  }
  for (const id of visible) {
    const count = announced.filter(name => name === id).length;
    if (count === 0) found.push(violationOf(file, 1, `the registry allows ${id} in a plugin context and the adapter does not announce it`));
    if (count > 1) found.push(violationOf(file, 1, `the stdio adapter announces ${id} ${count} times`));
  }
  for (const method of source.protocolMethods) {
    if (!allowed.has(method.method)) {
      found.push(violationOf(source.protocolFile, method.line, `the plugin protocol states the message "${method.method}", which is neither a lifecycle message nor a registry operation`));
    }
  }
  for (const method of source.manualMethods) {
    found.push(violationOf(method.file ?? file, method.line, `the stdio adapter registers the applied method "${method.method}" by hand, and an applied method is a registry operation`));
  }
  for (const site of source.parserSites) {
    found.push(violationOf(source.parserFile, site.line, `${site.what} parses the command line itself, and the plugin's commands are Commander commands of the registry`));
  }
  return orderedViolations(found);
}

/**
 * The command line and the wiki read a product's graph through its API, never through
 * the store or the graph's own modules: a surface that imports the storage layer or a
 * graph reader answers from the process it runs in, and the product's revisions,
 * permissions and transactions are then somebody else's to keep.
 *
 * The rule reads the two modules the command line surface is built from and every
 * module of the browser app, and refuses an import that resolves into the storage
 * layer, the SQL driver or the graph. The dependency rules say the same about the
 * storage layer for the whole repository; this one names the two surfaces by module.
 */
export function surfaceImportViolations(root: string): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const files = [
    'src/product/cli.ts',
    'src/product/graph-cli.ts',
    ...moduleSet(root, ['wiki/app/src']).modules.filter((file) => !/\\.test\\.tsx?$/u.test(file)),
  ].filter((file) => existsSync(absolutePathOf(root, file)));
  for (const file of files) {
    const module = readModule(root, file);
    for (const node of nodesOf(module.tree)) {
      if (node['type'] !== 'ImportDeclaration') continue;
      const specifier = stringValue(node['source'] as Node);
      if (specifier === undefined || !specifier.startsWith('.')) continue;
      // A specifier written in TypeScript names the module after transpiling: `.js` is `.ts` on disk.
      const target = posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\.js$/u, '.ts');
      if (!/^src\/(?:adapters\/|graph\/|sql-driver\.ts$|fill\/)/u.test(target)) continue;
      found.push(violationOf(file, lineOf(module, node), `the ${file.startsWith('wiki/app/src/') ? 'wiki' : 'command line'} imports ${target}: a surface reads a product through its operations, never through the store or the graph`));
    }
  }
  return orderedViolations(found);
}

/**
 * The wire answers the app answered pass the operation's own schemas: a success
 * body its output accepts, and a refusal the one operation error accepts with a
 * code the operation declares. A body either schema refuses is the surface answering
 * outside its contract, whatever the handler meant.
 */
export function wireViolations(
  entries: readonly Operation[],
  answers: readonly { readonly id: string; readonly status: number; readonly body: unknown }[],
): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const file = 'src/server/operations.ts';
  for (const answer of answers) {
    const entry = entries.find((candidate) => candidate.id === answer.id);
    if (entry === undefined) {
      found.push(violationOf(file, 1, `the wire answered ${answer.id}, and the registry does not hold that operation`));
      continue;
    }
    if (answer.status >= 200 && answer.status < 300) {
      if (!entry.output.safeParse(answer.body).success) {
        found.push(violationOf(file, 1, `the success answer of ${entry.id} does not pass the operation's output schema`));
      }
      continue;
    }
    const parsed = operationError.safeParse(answer.body);
    if (!parsed.success) {
      found.push(violationOf(file, 1, `the refusal of ${entry.id} does not pass the one operation error`));
    } else if (!entry.errors.includes(parsed.data.error.code)) {
      found.push(violationOf(file, 1, `the refusal of ${entry.id} carries ${parsed.data.error.code}, which the operation does not declare`));
    }
    if (answer.status < 400 || answer.status > 599) {
      found.push(violationOf(file, 1, `the refusal of ${entry.id} answers the status ${answer.status}`));
    }
  }
  return orderedViolations(found);
}

/**
 * The permissions of each surface's context, held to the literals of the modules that
 * build them: a permission the product grants and this gate does not read would make
 * every list the gate compares a list of another product.
 */
export function scopePermissionViolations(root: string, scopes: readonly ScopePermission[] = SCOPES): ArchitectureViolation[] {
  const found: ArchitectureViolation[] = [];
  const checks: readonly { readonly file: string; readonly audience: OperationContext['audience'] }[] = [
    { file: 'src/server/knowledge.ts', audience: 'published' },
    { file: 'src/fill/attempt-api.ts', audience: 'attempt' },
    { file: 'src/product/graph-cli.ts', audience: 'local' },
  ];
  for (const check of checks) {
    if (!existsSync(absolutePathOf(root, check.file))) continue;
    const module = readModule(root, check.file);
    const stated = new Set<string>();
    for (const node of nodesOf(module.tree)) {
      if (node['type'] !== 'KeyValueProperty' || !named(node['key'], 'permissions')) continue;
      const value = node['value'] as Node | undefined;
      if (value?.['type'] !== 'ArrayExpression') continue;
      for (const element of (value['elements'] as Node[] | undefined) ?? []) {
        const text = stringValue(((element as Node)?.['expression'] as Node | undefined) ?? element);
        if (text !== undefined) stated.add(text);
      }
    }
    if (stated.size === 0) continue;
    const expected = scopes.find((scope) => scope.audience === check.audience)!.permissions;
    const missing = [...expected].filter((permission) => !stated.has(permission));
    const extra = [...stated].filter((permission) => !expected.includes(permission as never));
    if (missing.length === 0 && extra.length === 0) continue;
    found.push(violationOf(check.file, 1, `the ${check.audience} context grants ${[...stated].sort().join(', ')}, and the gate reads ${[...expected].sort().join(', ')}`));
  }
  return orderedViolations(found);
}

// ---- reading the sources -------------------------------------------------------------------------

type Node = Record<string, unknown>;

interface Module {
  readonly file: string;
  readonly tree: Node;
  readonly lineAt: (offset: number) => number;
}

function parseModule(root: string, file: string): Module {
  const path = absolutePathOf(root, file);
  const text = readFileSync(path, 'utf8');
  let tree: unknown;
  try {
    tree = parseSync(text, file.endsWith('.tsx') ? { syntax: 'typescript', tsx: true, decorators: true } : { syntax: 'typescript', decorators: true });
  } catch (error) {
    throw new Error(`${path}:1: the module could not be parsed by swc: ${(error as Error).message}`);
  }
  const bytes = new TextEncoder().encode(text);
  return {
    file, tree: tree as Node,
    lineAt: (offset: number): number => {
      let line = 1;
      const end = Math.max(1, Math.min(offset, bytes.length));
      for (let index = 0; index < end - 1; index += 1) if (bytes[index] === 0x0a) line += 1;
      return line;
    },
  };
}

function* nodesOf(value: unknown): Generator<Node> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodesOf(item);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const node = value as Node;
  yield node;
  for (const [key, entry] of Object.entries(node)) {
    if (key === 'span' || key === 'ctxt' || key === 'parent') continue;
    yield* nodesOf(entry);
  }
}

function stringValue(node: unknown): string | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const held = node as Node;
  return held['type'] === 'StringLiteral' && typeof held['value'] === 'string' ? held['value'] : undefined;
}

function named(node: unknown, name: string): boolean {
  return node !== null && typeof node === 'object' && (node as Node)['type'] === 'Identifier' && (node as Node)['value'] === name;
}

function lineOf(module: Module, node: Node): number {
  const span = node['span'] as { start: number } | undefined;
  return span === undefined ? 1 : module.lineAt(span.start);
}

/** The functions a node stands in, the nearest first. */
function enclosingFunctions(node: Node): Node[] {
  const chain: Node[] = [];
  let current = node['parent'] as Node | undefined;
  while (current !== undefined) {
    if (typeof current['type'] === 'string' && (/Function/u.test(current['type']) || current['type'] === 'ClassMethod')) chain.push(current);
    current = current['parent'] as Node | undefined;
  }
  return chain;
}

function functionName(node: Node): string | undefined {
  const identifier = (node['identifier'] ?? node['key']) as Node | undefined;
  if (identifier === undefined) return undefined;
  return identifier['type'] === 'Identifier' && typeof identifier['value'] === 'string' ? identifier['value'] : stringValue(identifier);
}

function link(node: unknown, parent: Node | undefined): void {
  if (Array.isArray(node)) {
    for (const item of node) link(item, parent);
    return;
  }
  if (node === null || typeof node !== 'object') return;
  const held = node as Node;
  if (typeof held['type'] === 'string') {
    if (parent !== undefined) held['parent'] = parent;
    for (const [key, entry] of Object.entries(held)) if (key !== 'span' && key !== 'ctxt' && key !== 'parent') link(entry, held);
    return;
  }
  for (const [key, entry] of Object.entries(held)) if (key !== 'span' && key !== 'ctxt' && key !== 'parent') link(entry, parent);
}

function readModule(root: string, file: string): Module {
  const module = parseModule(root, file);
  link(module.tree, undefined);
  return module;
}

/** The command line's own module, read from the source: its keys, its registrations and its dispatchers. */
export function commandSource(root: string, file = 'src/product/cli.ts'): CommandSource {
  const module = readModule(root, file);
  const commands: string[] = [];
  const registrations: CommanderRegistration[] = [];
  const dispatched: { word: string; line: number }[] = [];
  let groupsFromRegistry = false;
  for (const node of nodesOf(module.tree)) {
    if (node['type'] === 'VariableDeclaration') {
      for (const declaration of (node['declarations'] as Node[] | undefined) ?? []) {
        const name = declaration['id'] as Node | undefined;
        const init = declaration['init'] as Node | undefined;
        if (named(name, 'COMMANDS') && init?.['type'] === 'ObjectExpression') {
          for (const property of (init['properties'] as Node[] | undefined) ?? []) {
            const key = property['key'] as Node | undefined;
            const command = stringValue(key) ?? (key?.['type'] === 'Identifier' ? String(key['value']) : undefined);
            if (command !== undefined) commands.push(command);
          }
        }
        if (named(name, 'operationGroups') && init?.['type'] === 'NewExpression') {
          groupsFromRegistry = nodesOf(init).some((child) => child['type'] === 'Identifier' && child['value'] === 'operations');
        }
      }
    }
    if (node['type'] !== 'CallExpression') continue;
    const callee = node['callee'] as Node | undefined;
    if (callee?.['type'] !== 'MemberExpression') continue;
    const property = callee['property'] as Node | undefined;
    const call = (['command', 'addCommand', 'alias', 'aliases'] as const).find((name) => named(property, name));
    if (call === undefined) continue;
    const args = (node['arguments'] as Node[] | undefined) ?? [];
    const first = ((args[0] as Node | undefined)?.['expression'] as Node | undefined) ?? args[0] as Node | undefined;
    const literal = stringValue(first);
    const dynamic = first?.['type'] === 'Identifier' ? String(first['value']) : undefined;
    // The two builder sites take the name from `COMMANDS` or from a registry entry: the group a native command is made
    // for is the key the loop reads, and the subcommand is the entry's own word. A name written by hand anywhere else is
    // a command beside the list.
    const site = enclosingFunctions(node).map(functionName).find((name) => name === 'configureProductCommand' || name === 'configureOperationCommands');
    if (literal !== undefined) registrations.push({ call, name: literal, line: lineOf(module, node) });
    else if (site === undefined) registrations.push({ call, name: dynamic ?? '<computed>', line: lineOf(module, node) });
  }
  for (const node of nodesOf(module.tree)) {
    if (node['type'] !== 'BinaryExpression') continue;
    if (node['operator'] !== '===' && node['operator'] !== '==') continue;
    const left = node['left'] as Node | undefined;
    const right = node['right'] as Node | undefined;
    const word = dispatcherWord(left, right) ?? dispatcherWord(right, left);
    if (word !== undefined) dispatched.push({ word, line: lineOf(module, node) });
  }
  return { file, commands, registrations, dispatched, groupsFromRegistry };
}

/** The command word a comparison dispatches: `args[0] === 'plugin'`, with the first argument on one side. */
function dispatcherWord(word: Node | undefined, literal: Node | undefined): string | undefined {
  if (word?.['type'] !== 'MemberExpression' || literal?.['type'] !== 'StringLiteral') return undefined;
  const object = word['object'] as Node | undefined;
  const property = word['property'] as Node | undefined;
  const key = property?.['type'] === 'Computed' ? (property['expression'] as Node | undefined) : property;
  const index = key?.['type'] === 'NumericLiteral' ? Number(key['value']) : undefined;
  if (object?.['type'] !== 'Identifier' || (object['value'] !== 'args' && object['value'] !== 'argv') || index !== 0) return undefined;
  const value = String(literal['value']);
  return value.startsWith('-') || value === 'help' ? undefined : value;
}

/** The plugin protocol and the plugin's local commands, read from the source. */
export function pluginSource(root: string): PluginSource {
  const protocol = readModule(root, 'src/plugin/protocol.ts');
  const protocolMethods: { method: string; line: number }[] = [];
  for (const node of nodesOf(protocol.tree)) {
    if (node['type'] !== 'KeyValueProperty' || !named(node['key'], 'method')) continue;
    const value = node['value'] as Node | undefined;
    // `method: Type.Literal('introduce')`: the message's own name, as the schema states it.
    if (value?.['type'] !== 'CallExpression') continue;
    const args = (value['arguments'] as Node[] | undefined) ?? [];
    const first = ((args[0] as Node | undefined)?.['expression'] as Node | undefined) ?? args[0] as Node | undefined;
    const name = stringValue(first);
    if (name !== undefined) protocolMethods.push({ method: name, line: lineOf(protocol, node) });
    else if (first?.['type'] === 'Identifier') {
      // `ControlRequest('pause' | 'resume' | 'stop')`: a helper's parameter names the messages, and the literals of its
      // own union type are the messages the protocol states.
      const literals = parameterLiterals(node, String(first['value']));
      if (literals.length === 0) protocolMethods.push({ method: `<${String(first['value'])}>`, line: lineOf(protocol, node) });
      else for (const literal of literals) protocolMethods.push({ method: literal, line: lineOf(protocol, node) });
    }
  }
  const stdio = readModule(root, 'src/plugin/stdio-operations.ts');
  const manualMethods: { method: string; line: number; file?: string }[] = [];
  for (const node of nodesOf(stdio.tree)) {
    if (node['type'] !== 'CallExpression') continue;
    const callee = node['callee'] as Node | undefined;
    if (callee?.['type'] !== 'MemberExpression') continue;
    if (!named(callee['property'], 'addMethodAdvanced') && !named(callee['property'], 'addMethod')) continue;
    const args = (node['arguments'] as Node[] | undefined) ?? [];
    const first = ((args[0] as Node | undefined)?.['expression'] as Node | undefined) ?? args[0] as Node | undefined;
    const name = stringValue(first);
    // The adapter's own loop registers every registry operation by its id, which is a variable rather than a literal.
    if (name === undefined) continue;
    manualMethods.push({ method: name, line: lineOf(stdio, node) });
  }
  // The applied methods are the registry's: the adapter maps the operations that carry `stdio`, and no name of its own.
  let registersFromRegistry = false;
  for (const node of nodesOf(stdio.tree)) {
    if (node['type'] !== 'VariableDeclarator') continue;
    const id = node['id'] as Node | undefined;
    if (!named(id, 'entries')) continue;
    const init = node['init'] as Node | undefined;
    if (init === undefined) continue;
    const wired = nodesOf(init).some((child) => {
      if (child['type'] !== 'CallExpression') return false;
      const callee = child['callee'] as Node | undefined;
      const object = callee?.['object'] as Node | undefined;
      const property = callee?.['property'] as Node | undefined;
      if (!named(object, 'operations') || !named(property, 'filter')) return false;
      return nodesOf(child).some((argument) => argument['type'] === 'MemberExpression' && named(argument['property'], 'stdio'));
    });
    registersFromRegistry = wired;
  }
  const host = readModule(root, 'src/plugin/host.ts');
  const forwards = new Set<string>();
  for (const node of nodesOf(host.tree)) {
    const names = enclosingFunctions(node).map(functionName);
    if (node['type'] === 'CallExpression') {
      const callee = node['callee'] as Node | undefined;
      const member = callee?.['property'];
      if (named(member, 'receive') && names.includes('open')) forwards.add('receive');
      if (named(member, 'answerApplication') && names.includes('receive')) forwards.add('answerApplication');
      if (named(callee, 'receivePluginOperation') && names.includes('answerApplication')) forwards.add('dispatch');
    }
    if (node['type'] === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(String(node['operator']))) {
      const methodComparedWith = (member: unknown, literal: unknown): string | undefined => {
        const access = member as Node | undefined;
        return access?.['type'] === 'MemberExpression' && named(access['property'], 'method') ? stringValue(literal) : undefined;
      };
      const method = methodComparedWith(node['left'], node['right']) ?? methodComparedWith(node['right'], node['left']);
      if (method !== undefined && !LIFECYCLE_MESSAGES.includes(method)) {
        manualMethods.push({ method, line: lineOf(host, node), file: host.file });
      }
    }
  }
  registersFromRegistry &&= forwards.size === 3;
  const parser = readModule(root, 'src/plugin/cli.ts');
  const parserSites: { what: string; line: number }[] = [];
  for (const node of nodesOf(parser.tree)) {
    if (node['type'] === 'ImportDeclaration') {
      const source = stringValue(node['source'] as Node);
      if (source === 'commander' || source === 'node:util') parserSites.push({ what: `the import ${source}`, line: lineOf(parser, node) });
      continue;
    }
    if (node['type'] !== 'MemberExpression') continue;
    const object = node['object'] as Node | undefined;
    const property = node['property'] as Node | undefined;
    if (named(object, 'process') && (named(property, 'argv') || named(property, 'execArgv'))) {
      parserSites.push({ what: 'a read of process.argv', line: lineOf(parser, node) });
    }
  }
  return { protocolFile: 'src/plugin/protocol.ts', protocolMethods, manualMethods, parserFile: 'src/plugin/cli.ts', parserSites, registersFromRegistry };
}

/** The string literals of a function parameter's union type: the messages a helper parameterises. */
function parameterLiterals(node: Node, name: string): string[] {
  for (const fn of enclosingFunctions(node)) {
    for (const parameter of (fn['params'] as Node[] | undefined) ?? []) {
      if (!named(parameter, name)) continue;
      const annotation = parameter['typeAnnotation'] as Node | undefined;
      if (annotation === undefined) continue;
      const literals: string[] = [];
      for (const child of nodesOf(annotation)) {
        if (child['type'] === 'TsLiteralType') {
          const literal = stringValue(child['literal']);
          if (literal !== undefined) literals.push(literal);
        }
      }
      if (literals.length > 0) return literals;
    }
  }
  return [];
}

/** The route table the server builds, as read-surfaces reads it: the one reader of the table, mounts followed. */
export function sourceRoutes(root: string): SourceRoute[] {
  return registrationsOf(root).map((registration) => ({
    file: registration.source, line: registration.line, app: registration.app, call: registration.callName,
    methods: registration.methods?.map(method => method === '*' ? 'ALL' : method) ?? [],
    path: registration.path,
    // A mount or a registration beside the helper names one address; a route names its method and its address.
    written: registration.outsideHelper === true || registration.unresolvedMount === true
      ? registration.written.replace(/^(['"`])(.*)\1$/u, '$2')
      : `${registration.methods?.join(',') ?? registration.writtenMethod} ${registration.written.replace(/^(['"`])(.*)\1$/u, '$2')}`,
    ...(registration.outsideHelper === undefined ? {} : { outsideHelper: registration.outsideHelper }),
    ...(registration.unresolvedMount === undefined ? {} : { unresolved: registration.unresolvedMount }),
  }));
}

// ---- the build, and the rule ---------------------------------------------------------------------

export function publishedHandler(scope: OperationContext): ServerHandler {
  return createHandler({
    log: () => {}, errorLog: () => {},
    // Discovery only needs the operation scope. Other wiki services are never invoked here.
    wiki: {} as import('../../../src/server/wiki-app.js').WikiPart,
    knowledge: { operations: scope } as import('../../../src/server/knowledge.js').KnowledgePart,
  });
}

/** Read the route table and the discovery resources from the same handler. */
export async function readSurface(
  routes: readonly SurfaceRoute[], request: (path: string) => Response | Promise<Response>,
): Promise<BuiltSurface> {
  const openapi: OpenApiEntry[] = [];
  interface Documented {
    operationId?: string;
    parameters?: { name?: string; in?: string; required?: boolean; schema?: unknown }[];
    requestBody?: { required?: boolean; content?: Record<string, { schema?: { $ref?: string } }> };
    responses?: Record<string, unknown>;
  }
  const read = async <T>(path: string): Promise<T | undefined> => {
    const answer = await request(path);
    return answer.ok ? await answer.json().catch(() => undefined) as T | undefined : undefined;
  };
  const document = await read<{
    paths?: Record<string, Record<string, Documented>>;
    components?: { schemas?: Record<string, unknown> };
  }>('/api/openapi.json');
  for (const [path, methods] of Object.entries(document?.paths ?? {})) {
    for (const [method, entry] of Object.entries(methods)) {
      const declared = entry.requestBody?.content?.['application/json']?.schema;
      const prefix = '#/components/schemas/';
      const ref = declared?.$ref;
      const component = ref?.startsWith(prefix) ? document?.components?.schemas?.[ref.slice(prefix.length)] : undefined;
      const body = component === undefined || ref === undefined ? declared : JSON.parse(JSON.stringify(component),
        (key, value: unknown) => key === '$ref' && typeof value === 'string' && value.startsWith(ref + '/') ? '#' + value.slice(ref.length) : value);
      openapi.push({
        method, path, operationId: String(entry.operationId),
        responses: Object.keys(entry.responses ?? {}),
        parameters: (entry.parameters ?? []).map(parameter => ({
          name: String(parameter.name), in: String(parameter.in), required: parameter.required === true, schema: parameter.schema,
        })),
        bodySchema: body,
        bodyRequired: entry.requestBody?.required,
      });
    }
  }
  const list = await read<{ data?: Record<string, unknown>[] }>('/api/operations');
  const described = Array.isArray(list?.data) ? list.data : [];
  const describedOne = new Map<string, Record<string, unknown>>();
  for (const record of described) {
    if (typeof record?.['id'] !== 'string') continue;
    const single = await read<{ data?: Record<string, unknown> }>(`/api/operations/${encodeURIComponent(record['id'])}`);
    if (single?.data !== undefined) describedOne.set(record['id'], single.data);
  }
  return { routes, openapi, described, describedOne };
}

export function builtSurfaceOf(app: Hono): Promise<BuiltSurface> {
  return readSurface(app.routes.map(({ method, path }) => ({ method, path })), path => app.request(path));
}

/** Run the actual product parser's registration step for each command it accepts. */
export function commanderLeaves(audience: 'published' | 'attempt'): string[][] {
  const previous = process.env.MADARCH_RUN_TOKEN;
  if (audience === 'attempt') process.env.MADARCH_RUN_TOKEN = 'gate-attempt';
  else delete process.env.MADARCH_RUN_TOKEN;
  try {
    const leaves: string[][] = [];
    const walk = (command: Command, path: string[]): void => {
      if (command.commands.length === 0) leaves.push(path);
      for (const child of command.commands) walk(child, [...path, child.name()]);
    };
    for (const name of Object.keys(COMMANDS)) {
      const { program } = createProductCommand([name]);
      for (const group of program.commands) {
        // The legacy parser registers all service groups on each invocation.
        if (group.name() === name) walk(group, [group.name()]);
      }
    }
    return leaves;
  } finally {
    if (previous === undefined) delete process.env.MADARCH_RUN_TOKEN;
    else process.env.MADARCH_RUN_TOKEN = previous;
  }
}

/**
 * Every violation of the structural surface rule at `root`: the registry's table,
 * the trees the product builds, the wire answers, the command line and route table
 * of the source, the plugin protocol, and the contexts' own permissions.
 *
 * The built trees are the product's own, so the rule reads them only at the
 * repository this module belongs to; a fixture checkout holds no registry to build.
 */
export async function surfaceViolations(root: string): Promise<ArchitectureViolation[]> {
  if (resolve(root) !== resolve(repositoryRoot())) return [];
  const found: ArchitectureViolation[] = [];
  found.push(...registryTableViolations(operations));
  found.push(...scopePermissionViolations(root));
  found.push(...surfaceImportViolations(root));

  const unused = async () => { throw new Error('Route inspection must not use the authorization store.'); };
  const access = createHttpAccess({
    appFolder: undefined, daemonToken: undefined,
    authorization: { exchange: unused, authenticateBearer: unused, authenticate: unused, renew: unused, localSession: unused },
  });
  const published = publishedScope();
  const handler = publishedHandler(published);
  found.push(...authorizationRouteViolations(access.routes(handler.routes()), new Set()));
  const rest = await readSurface(handler.routes(), path => handler(new Request(`http://localhost${path}`)));
  const attempt = attemptScope();
  // Discovery reads grants, never the database. The bound wire case supplies an actual graph owner.
  const source: AgentGraphSource = { folder: root, owner: { transaction: async () => {
    throw new Error('Discovery must not open a graph transaction.');
  } } };
  const serving = startAgentGraph(source, { runId: attempt.attempt!.run, unitId: attempt.attempt!.unit, commands: attemptPort });
  try {
    const scoped = await readSurface(serving.routes(), path => fetch(serving.endpoint.url + path, {
      headers: { authorization: `Bearer ${serving.endpoint.token}` },
    }));
    for (const [scope, built] of [[published, rest], [attempt, scoped]] as const) {
      found.push(...builtRouteViolations(operations, scope, built));
      found.push(...openApiViolations(operations, scope, built));
      found.push(...describeViolations(operations, scope, built));
    }
  } finally {
    await serving.close();
  }
  for (const audience of ['published', 'attempt'] as const) {
    found.push(...builtCommandViolations(operations, commanderLeaves(audience), audience));
  }

  found.push(...attemptReadAudienceViolations(operations), ...pluginSurfaceViolations(operations, pluginSource(root)));

  const registryGroups = [...new Set(operations.flatMap((entry) => (entry.command === undefined ? [] : [entry.command[0]!])))].sort();
  const command = commandSource(root);
  found.push(...commandSourceViolations(command, registryGroups));
  if (!command.groupsFromRegistry) {
    found.push(violationOf('src/product/cli.ts', 1, 'the set of native command groups is not built from the operation registry'));
  }

  const operationRoutes = operations
    .filter((entry): entry is Operation & { method: string; path: string } => entry.method !== undefined && entry.path !== undefined)
    .map((entry) => ({ method: entry.method, path: entry.path }));
  found.push(...routeSourceViolations(sourceRoutes(root), operationRoutes));

  return orderedViolations(found);
}
