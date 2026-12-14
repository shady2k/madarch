import { z } from 'zod';
import type { Command } from 'commander';
import { basename, resolve } from 'node:path';
import { productWikiBase } from '../knowledge/addresses.js';
import { attemptUnitPathValue, failure, issuePath, operationNoteHeader, operationPathValue, suppliedAuthorship, type Operation } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { operations } from '../operations/registry.js';
import type { WorkImportReport } from '../operations/work.js';
import { withSpan } from '../obs/trace.js';
import { apiAddress, API_URL_OPTION_HELP, CredentialError, PRODUCT_OPTION_HELP, resolveCliCredential, resolveCliEndpoint, verifyPersonCliCredential } from './cli-authorization.js';
import { credentialHelp, fillAccessToken } from '../operations/credentials.js';
import { daemonUrl } from './daemon.js';
import { productsHome } from './home.js';
import { productInHome } from './list.js';
import { whereAmI } from './lifecycle.js';

interface LocationOptions {
  product?: string;
  home?: string;
  apiUrl?: string;
  json?: boolean;
  stdin?: boolean;
  local?: boolean;
  wait?: boolean;
  tokenFile?: string;
}

const optionText = z.string().trim().min(1);
const locationSchema = z.strictObject({
  product: optionText.optional(), home: optionText.optional(), apiUrl: optionText.optional(), tokenFile: optionText.optional(),
  json: z.boolean().optional(), stdin: z.boolean().optional(), local: z.boolean().optional(), wait: z.boolean().optional(),
});

function parseLocationOptions(options: LocationOptions) {
  return locationSchema.safeParse(Object.fromEntries(Object.entries(options).filter(([name]) => Object.hasOwn(locationSchema.shape, name))));
}

interface GraphAnswer {
  data?: {
    kinds?: { kind: string; label: string; count: number }[];
    hits?: { ref: { uid: string }; kind: string; label: string }[];
    entities?: { ref: { uid: string }; identity: { kind: string }; label: string }[];
    text?: string;
  };
  error?: { code?: string; message: string; path?: string; fixHint?: string };
  _meta?: { ignored_arguments?: { path: string; value: string }[]; truncated?: boolean };
}

function printAnswer(value: unknown, json: boolean, graph = true): void {
  if (json) { console.log(JSON.stringify(value)); return; }
  const answer = value as GraphAnswer;
  if (answer.error !== undefined) {
    console.error(`${answer.error.message}${answer.error.path === undefined ? '' : ` (${answer.error.path})`}`);
    return;
  }
  if (!graph) { console.log(JSON.stringify(value, null, 2)); return; }
  if (answer.data?.text !== undefined) { process.stdout.write(answer.data.text); return; }
  if (Array.isArray(answer.data) || (answer.data !== undefined && 'command' in answer.data)) {
    console.log(JSON.stringify(answer.data, null, 2));
    return;
  }
  for (const item of answer.data?.kinds ?? []) console.log(`${item.kind}  ${item.label}  ${item.count}`);
  for (const item of answer.data?.hits ?? []) console.log(`${item.ref.uid}  ${item.kind}  ${item.label}`);
  for (const item of answer.data?.entities ?? []) console.log(`${item.ref.uid}  ${item.identity.kind}  ${item.label}`);
  for (const argument of answer._meta?.ignored_arguments ?? []) console.error(`ignored_arguments ${JSON.stringify(argument)}`);
  if (answer._meta?.truncated) console.error('The response is truncated. Continue with the cursor from --json.');
}

class ArgumentError extends Error {}

function scopedOperationUrl(options: LocationOptions): URL {
  const endpoint = process.env.MADARCH_API_URL;
  const local = endpoint === undefined ? daemonUrl({ home: options.home, preferPublic: true }) : undefined;
  if (endpoint === undefined && local === undefined) throw new Error('No madarch daemon is running for this products home. Run madarch start.');
  const url = apiAddress(endpoint ?? local!);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/') {
    throw new Error('The fill endpoint must be HTTP on 127.0.0.1.');
  }
  return url;
}

async function operationEndpoint(options: LocationOptions): Promise<{ url: URL; local: boolean }> {
  if (process.env.MADARCH_RUN_TOKEN !== undefined) return { url: scopedOperationUrl(options), local: false };
  return await resolveCliEndpoint({ apiUrl: options.apiUrl, home: options.home });
}

/** The product folder a `--product` value names: a plain name or a folder path, reduced to its last segment. */
function productNameOf(given: string): string {
  const trimmed = given.trim();
  const name = basename(resolve(trimmed));
  if (!operationPathValue.safeParse(name).success) {
    throw new ArgumentError(`--product ${JSON.stringify(given)} does not name a valid product folder.`);
  }
  return name;
}

function decodedProductSegment(raw: string, source: string): string {
  let name: string;
  try { name = decodeURIComponent(raw); } catch { throw new ArgumentError(`${source} has an invalid product name encoding.`); }
  if (!operationPathValue.safeParse(name).success) {
    throw new ArgumentError(`${source} does not name a valid product.`);
  }
  return name;
}

/**
 * Applies the explicit endpoint contract: a server URL with `--product` selects that product's route; a product URL
 * stands as it is and agrees with `--product` when both are given; a bare server URL answers which product to use.
 */
function explicitProductRoute(address: URL, product: string | undefined): { route?: string; discover: boolean } {
  let collapsed = address.pathname;
  while (collapsed.includes('//')) collapsed = collapsed.replaceAll('//', '/');
  const path = collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
  if (path === '/') {
    if (product !== undefined) return { route: productWikiBase(productNameOf(product)), discover: false };
    return { discover: true };
  }
  if (path === '/products') {
    throw new ArgumentError(`The --api-url ${address.href} names no product: append /products/<name> or pass --product <name>.`);
  }
  if (path.startsWith('/products/')) {
    const raw = path.slice('/products/'.length);
    if (raw === '' || raw.includes('/')) {
      throw new ArgumentError(`The --api-url ${address.href} is not a product URL of the form http://host:port/products/<name>.`);
    }
    const name = decodedProductSegment(raw, `The --api-url ${address.href}`);
    if (product !== undefined) {
      const given = productNameOf(product);
      if (given !== name) {
        throw new ArgumentError(`--product ${JSON.stringify(product)} conflicts with the product ${JSON.stringify(name)} named in --api-url ${address.href}.`);
      }
    }
    return { route: productWikiBase(name), discover: false };
  }
  if (product !== undefined) {
    throw new ArgumentError(`--product ${JSON.stringify(product)} needs a server or product --api-url, not ${address.href}.`);
  }
  return { discover: false };
}

async function discoverProductRoute(address: URL, credential: Awaited<ReturnType<typeof resolveCliCredential>>): Promise<string | undefined> {
  const headers = { accept: 'application/json', authorization: `Bearer ${credential.token}` };
  const response = await withSpan('cli.product.discover', { 'server.origin': address.origin }, () => fetch(new URL('/api/products', address.origin), {
    headers, redirect: 'error', signal: AbortSignal.timeout(10_000),
  })).catch(() => undefined);
  if (response === undefined) throw new Error(`The server at ${address.origin} could not be reached to list products.`);
  if (response.status === 401) throw new CredentialError(`The server refused the ${credential.source} credential.`);
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`The server at ${address.origin} could not list products (HTTP ${response.status}).`);
  }
  const body = await response.json().catch(() => undefined) as { products?: unknown } | undefined;
  if (!Array.isArray(body?.products)) {
    throw new ArgumentError(`The server at ${address.origin} did not answer which product to use: supply --product <name> or a product URL (http://host:port/products/<name>).`);
  }
  const folders = body.products.flatMap(item => {
    if (typeof item === 'string') return [item];
    if (item !== null && typeof item === 'object' && typeof (item as { folder?: unknown }).folder === 'string') return [(item as { folder: string }).folder];
    return [];
  });
  if (folders.length === 0) {
    throw new ArgumentError(`No product is available at ${address.origin}: supply --product <name> or a product URL.`);
  }
  if (folders.length > 1) {
    throw new ArgumentError(`The server at ${address.origin} serves several products (${folders.join(', ')}): supply --product <name> or a product URL.`);
  }
  const name = decodedProductSegment(encodeURIComponent(folders[0]!), `The product at ${address.origin}`);
  return productWikiBase(name);
}

function setInput(input: Record<string, unknown>, path: readonly (string | number)[], value: unknown): void {
  // Build the nested shape from registry-owned paths only.
  let target = input;
  for (let index = 0; index < path.length - 1; index++) {
    target = (target[path[index]!] ??= typeof path[index + 1] === 'number' ? [] : {}) as Record<string, unknown>;
  }
  target[path.at(-1)!] = value;
}

function cliValue(value: string | boolean, type: import('../operations/contract.js').WireType): unknown {
  if (typeof value === 'boolean') return value;
  return type === 'strings' ? value.split(',').map(word => word.trim()) : decodeValue(value, type);
}

function assignments(entries: string[], option: string): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    const name = entry.slice(0, equals);
    if (equals <= 0 || Object.hasOwn(result, name)) throw new Error(`--${option} requires a unique name=value.`);
    const value = entry.slice(equals + 1);
    try { result[name] = JSON.parse(value); }
    catch { result[name] = value; }
  }
  return result;
}

const optionFlag = (name: string) => Array.from(name, letter => letter >= 'A' && letter <= 'Z' ? '-' + letter.toLowerCase() : letter).join('');

function requestFailure(error: unknown, options: LocationOptions): number {
  const code = error instanceof CredentialError ? 'INVALID_TOKEN' : error instanceof ArgumentError ? 'INVALID_ARGUMENT' : 'OPERATION_UNAVAILABLE';
  printAnswer(failure(code, error instanceof Error ? error.message : String(error)).answer, options.json === true);
  return code === 'INVALID_ARGUMENT' ? 2 : 1;
}

function localProductOf(options: LocationOptions): { route?: string; folder: string; home: string } {
  const home = resolve(productsHome(process.env, options.home));
  const productOption = options.product;
  const named = productOption !== undefined && basename(productOption) === productOption && operationPathValue.safeParse(productOption).success;
  const folder = named ? resolve(home, productOption) : resolve(productOption ?? process.cwd());
  let product = productInHome(folder, home);
  if (product === undefined && !named) {
    const located = whereAmI({ folder });
    if (located.outcome !== 'none' && located.outcome !== 'refused') product = productInHome(located.product, home);
  }
  return { route: product === undefined ? undefined : productWikiBase(basename(product.folder)), folder, home };
}

async function request(entry: Operation, options: LocationOptions, path: string, input: Record<string, unknown>, argv: readonly string[], stdin?: string): Promise<number> {
  const runToken = process.env.MADARCH_RUN_TOKEN;
  let productRoute: string | undefined;
  let discoverProduct = false;
  let credential;
  let address: URL;
  let endpoint: { url: URL; local: boolean };
  try {
    endpoint = await operationEndpoint(options);
  } catch (error) {
    // Preserve a refusal for an explicit path even if its daemon is down.
    if (runToken === undefined && options.apiUrl === undefined && process.env.MADARCH_API_URL === undefined &&
        (options.home === undefined || (options.product !== undefined && basename(options.product) !== options.product))) {
      const local = localProductOf(options);
      if (local.route === undefined) {
        printAnswer(failure('OPERATION_UNAVAILABLE', `The folder ${JSON.stringify(local.folder)} is not a product in ${JSON.stringify(local.home)}.`, '/product').answer as GraphAnswer, options.json === true);
        return 2;
      }
    }
    return requestFailure(error, options);
  }
  try {
    address = endpoint.url;
    if (runToken === undefined && endpoint.local) {
      const local = localProductOf(options);
      if (local.route === undefined) {
        printAnswer(failure('OPERATION_UNAVAILABLE', `The folder ${JSON.stringify(local.folder)} is not a product in ${JSON.stringify(local.home)}.`, '/product').answer as GraphAnswer, options.json === true);
        return 2;
      }
      productRoute = local.route;
    } else if (runToken === undefined) {
      const resolved = explicitProductRoute(address, options.product);
      productRoute = resolved.route;
      discoverProduct = resolved.discover;
    }
    if (runToken === undefined) {
      credential = await resolveCliCredential(address.origin, options.tokenFile);
      if (discoverProduct) productRoute = await discoverProductRoute(address, credential);
    } else if (!fillAccessToken.safeParse(runToken).success || options.tokenFile !== undefined || options.apiUrl !== undefined) {
      throw new CredentialError('The fill command requires its own MADARCH_RUN_TOKEN and its pinned endpoint.');
    }
  } catch (error) {
    return requestFailure(error, options);
  }
  let response: Response;
  let fetchOperation: (entry: Operation, url: URL, body?: string) => Promise<Response>;
  let productBase: URL;
  try {
    const url = address;
    if (productRoute !== undefined) url.pathname = productRoute;
    productBase = new URL(url);
    const base = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    url.pathname = base + path;
    if (entry.method === 'GET') {
      for (const [key, value] of Object.entries(input)) {
        const type = entry.query?.[key];
        if (type === 'strings' && Array.isArray(value) && value.length > 0 && value.every(part => typeof part === 'string')) {
          for (const part of value) url.searchParams.append(key, part);
        } else if (type !== 'strings' && ['string', 'number', 'boolean'].includes(typeof value)) {
          url.searchParams.append(key, options.stdin && typeof value !== (type === 'integer' ? 'number' : type === 'boolean' ? 'boolean' : 'string') ? '' : String(value));
        } else {
          printAnswer(failure('INVALID_ARGUMENT', 'The value cannot be encoded as a query parameter.', '/' + key).answer as GraphAnswer, options.json === true);
          return 2;
        }
      }
    }
    const headers = new Headers({ accept: 'application/json' });
    if (runToken !== undefined) {
      headers.set('authorization', `Bearer ${runToken}`);
      headers.set('x-madarch-argv', Buffer.from(JSON.stringify(argv), 'utf8').toString('base64url'));
    } else if (credential !== undefined) {
      headers.set('authorization', `Bearer ${credential.token}`);
    }
    fetchOperation = (operation, address, body) => withSpan('cli.operation.request', { 'operation.id': operation.id }, () => fetch(address, {
      method: operation.method!, headers, redirect: 'error',
      ...(operation.method! !== 'GET' ? {
        body, headers: new Headers([...headers, ['content-type', 'application/json']]),
      } : {}),
    }));
    const body = entry.command![1] === 'unit' ? stdin
      : entry.method !== 'GET' ? JSON.stringify(input)
        : undefined;
    response = await fetchOperation(entry, url, body);
  } catch (error) {
    return requestFailure(error, options);
  }
  if (response.status === 401 && credential !== undefined) {
    return requestFailure(new CredentialError(`The server refused the ${credential.source} credential.`), options);
  }
  // A note about the fill's own limit rides the response beside the answer, never inside it: it goes to standard error,
  // where a reader of the JSON does not mistake it for data (owner's decision, 2026-12-12, ALX-3869).
  const note = response.headers.get(operationNoteHeader);
  if (note !== null && note !== '') {
    let words = note;
    try { words = decodeURIComponent(note); } catch { /* an unreadable encoding is still the note the server sent */ }
    console.error(words);
  }
  const responseValue: unknown = await response.json().catch(() => undefined);
  const error = (responseValue as GraphAnswer | null | undefined)?.error;
  if (responseValue === null || typeof responseValue !== 'object' || (!response.ok && typeof error?.message !== 'string')) {
    printAnswer(failure('OPERATION_UNAVAILABLE', `The API did not return an operation response (HTTP ${response.status}). Check the product address.`).answer as GraphAnswer, options.json === true);
    return 1;
  }
  if (response.ok && entry.id === 'work.import-beads' && !options.json) {
    const report = responseValue as WorkImportReport;
    const row = (title: string, counts: WorkImportReport['tasks']) =>
      `${title}: ${counts.inFile} in file, ${counts.inStore} in store, ${counts.skipped} skipped, ${counts.unmapped} unmapped, ${counts.created} created, ${counts.updated} updated`;
    console.log([
      `Beads import ${report.ok ? 'reconciled' : 'did not reconcile'} ${report.file}`,
      row('Tasks', report.tasks), row('Comments', report.comments), row('Links', report.links),
      ...Object.entries(report.relations).map(([kind, counts]) => row(kind, counts)),
      ...report.diagnostics,
    ].join('\n'));
  } else if (entry.textOutput) {
    const { diagnostic, ...answer } = responseValue as GraphAnswer & { diagnostic?: string };
    printAnswer(answer, options.json === true);
    if (!options.json && error?.fixHint !== undefined) console.error(error.fixHint);
    if (diagnostic !== undefined) console.error(diagnostic);
  } else {
    printAnswer(responseValue, options.json === true || entry.command![1] === 'unit', entry.command![0] === 'graph' || entry.command![0] === 'describe');
  }
  if (!response.ok) {
    const code = error?.code;
    if (entry.command![0] === 'work') {
      if (code === 'CONFLICT') return 3;
      if (code === 'WORK_REFUSED') return 4;
      if (code === 'RESERVATION_REFUSED') return 5;
      if (code === 'FORBIDDEN') return 1;
    }
    return response.status >= 500 ? 1 : 2;
  }
  if (response.ok && options.wait) {
    const runId = (responseValue as { runId?: string }).runId;
    if (typeof runId !== 'string') return 1;
    const show = operations.find(operation => operation.id === 'fill.show')!;
    const base = productBase.pathname;
    productBase.pathname = (base.endsWith('/') ? base.slice(0, -1) : base) + operationPath(show.path!, () => encodeURIComponent(runId));
    while (true) {
      await Bun.sleep(1000);
      const status = await fetchOperation(show, productBase);
      const body = await status.json() as { run?: { phase: string; final: boolean }; error?: { retryable?: boolean; message?: string } };
      if (!status.ok) {
        if (body.error?.retryable) continue;
        console.error(status.status === 401 && credential !== undefined ? `The server refused the ${credential.source} credential.`
          : body.error?.message ?? `Run status returned HTTP ${status.status}.`);
        return 1;
      }
      if (body.run === undefined) return 1;
      if (body.run.phase === 'paused') return 0;
      if (body.run.final) return ['succeeded', 'partial'].includes(body.run.phase) ? 0 : 1;
    }
  }
  if (entry.id === 'work.import-beads' && (responseValue as WorkImportReport).ok === false) return 2;
  if (entry.id === 'entity.import' && ((responseValue as { errors?: unknown[] }).errors?.length ?? 0) > 0) return 2;
  return 0;
}


/** The top-level keys a `--stdin` request takes, read from the registry's own input schema. */
function stdinKeys(entry: Operation): string[] {
  try {
    return Object.keys((entry.inputDescription() as { properties?: Record<string, unknown> }).properties ?? {});
  } catch {
    return [];
  }
}

function stdinHelp(entry: Operation): string {
  const keys = stdinKeys(entry);
  return keys.length === 0 ? 'Read one JSON request from standard input'
    : `Read one JSON request from standard input (top-level keys: ${keys.join(', ')})`;
}

async function localRequest(entry: Operation, options: LocationOptions, input: unknown): Promise<number> {
  try {
    if (process.env.MADARCH_RUN_TOKEN !== undefined) throw new CredentialError('Local operations are unavailable during a fill attempt.');
    const { origin } = (await operationEndpoint(options)).url;
    await verifyPersonCliCredential(origin, options.tokenFile);
  } catch (error) {
    return requestFailure(error, options);
  }
  let result;
  try {
    const localPlugin = {
      check: async (input: Parameters<typeof import('../plugin/cli.js').checkPlugin>[0]) => {
        const { checkPlugin } = await import('../plugin/cli.js');
        return await checkPlugin(input);
      },
      run: async (input: Parameters<typeof import('../plugin/cli.js').runPlugin>[0]) => {
        const { runPlugin } = await import('../plugin/cli.js');
        return await runPlugin(input);
      },
    };
    result = await entry.dispatch({ audience: 'local', permissions: ['local', 'discover'], localPlugin }, input);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    result = failure('INTERNAL', 'The local operation could not be completed.');
  }
  if (result.isError) {
    const answer = result.answer as GraphAnswer & { error: { code: string } };
    printAnswer(answer, options.json === true);
    return ['INVALID_ARGUMENT', 'OPERATION_UNAVAILABLE'].includes(answer.error.code) ? 2 : 1;
  }
  const answer = result.answer as { ok?: boolean; work?: string; lines?: { ok: boolean; text: string }[]; plugins?: { pluginFolder: string; closureHash: string; units: { unitId: string; state: string; cause?: { message: string } }[] }[] };
  if (options.json || answer.ok === undefined) printAnswer(answer as GraphAnswer, options.json === true);
  else {
    console.log(`work: ${answer.work}`);
    for (const line of answer.lines ?? []) console.log(`${line.ok ? 'ok  ' : 'fail'} ${line.text}`);
    for (const plugin of answer.plugins ?? []) {
      console.log(`plugin ${plugin.pluginFolder} (closure ${plugin.closureHash})`);
      for (const unit of plugin.units) console.log(`  ${unit.unitId}: ${unit.cause?.message ?? unit.state}`);
    }
    if (answer.lines !== undefined) console.log(answer.ok ? 'check: conforms' : 'check: does not conform');
  }
  return answer.ok === false ? 1 : 0;
}

export function configureOperationCommands(root: Command, name: string, accept: (exit: number) => void, argv: readonly string[]): void {
  root.description(({ graph: 'Read the product graph and pinned source text', describe: 'Discover the operation contract', entity: 'List and author entities', work: 'List, author and reserve work', plugin: 'Check and run local extraction plugins', fill: 'Plan, start, inspect and control product fills', access: 'Manage delegated access tokens' } as Record<string, string>)[name] ?? name);
  const audience = process.env.MADARCH_RUN_TOKEN === undefined ? 'published' : 'attempt';
  if (audience === 'published') root.addHelpText('after', '\n' + credentialHelp);
  if (name === 'fill' && audience === 'published') {
    root.option('--probe-acp', 'Report the agents available on this machine').option('--json', 'Print JSON')
      .option('--token-file <path>', 'Read the token from a file')
      .option('--api-url <url>', API_URL_OPTION_HELP).option('--home <folder>', 'Products home for local daemon discovery');
    root.action(async () => {
      const options = root.opts<LocationOptions & { probeAcp?: boolean }>();
      if (!options.probeAcp) { root.outputHelp(); return; }
      const location = parseLocationOptions(options);
      if (!location.success) {
        const issue = location.error.issues[0]!;
        printAnswer(failure('INVALID_ARGUMENT', issue.message, issuePath(issue)).answer, options.json === true);
        accept(2);
        return;
      }
      try {
        const { origin } = (await operationEndpoint(options)).url;
        await verifyPersonCliCredential(origin, options.tokenFile);
      } catch (error) {
        accept(requestFailure(error, options));
        return;
      }
      const { probeAcpAgents, formatAcpProbe } = await import('../fill/acp-probe.js');
      const report = await probeAcpAgents({ cwd: process.cwd() });
      console.log(options.json ? JSON.stringify(report) : formatAcpProbe(report));
    });
  }

  const commands = new Map<Command, Operation[]>();
  for (const entry of operations.filter(entry => entry.command?.[0] === name && (entry.audiences.includes(audience) || audience === 'published' && entry.audiences.includes('local')))) {
    let command = root;
    for (const word of entry.command!.slice(1)) command = command.commands.find(child => child.name() === word) ?? command.command(word);
    const variants = commands.get(command) ?? [];
    variants.push(entry);
    commands.set(command, variants);
  }
  if (!commands.has(root) && !(name === 'fill' && audience === 'published')) root.action(() => root.outputHelp());
  for (const [command, variants] of commands) {
    const entry = variants.find(variant => variant.argument !== undefined) ?? variants[0]!;
    const argument = entry.argument;
    command.description(entry.help).addHelpText('after', `\nExample:\n  ${entry.example}`)
      .option('--product <name>', PRODUCT_OPTION_HELP)
      .option('--home <folder>', 'Products home for local daemon discovery')
      .option('--api-url <url>', API_URL_OPTION_HELP)
      .option('--json', 'Print the JSON response');
    if (audience === 'published') {
      command.option('--token-file <path>', 'Read the token from a file');
      if (command !== root) command.addHelpText('after', '\n' + credentialHelp);
    }
    if (entry.audiences.includes('local') && entry.method !== undefined) command.option('--local', 'Discover local operator commands');
    if (entry.id === 'fill.start') command.option('--wait', 'Wait for this run by reading its status');
    if (entry.stdin) command.option('--stdin', stdinHelp(entry));
    const args = [argument, entry.trailingArgument].filter(arg => arg !== undefined);
    for (const arg of args) command.argument(`[${arg.name}${arg.variadic ? '...' : ''}]`, arg.help);
    for (const option of entry.options ?? []) {
      const flag = optionFlag(option.name);
      const spelling = `--${flag}${option.type === 'boolean' ? '' : ' <value>'}`;
      if (option.repeat || option.repeatJson) command.option(spelling, option.help, (value: string, prior: string[]) => [...prior, value], []);
      else command.option(spelling, option.help);
    }
    command.action(async (...values: unknown[]) => {
      const value = argument === undefined ? undefined : values[0];
      const options = command.opts<LocationOptions & Record<string, string | boolean | string[]>>();
      const parameters = (entry.options ?? []).filter(option => {
        const value = options[option.name];
        return value !== undefined && (!Array.isArray(value) || value.length > 0);
      });
      let input: Record<string, unknown> = {};
      let stdin: string | undefined;
      try {
        if (options.stdin) {
          if (args.some((_, index) => values[index] !== undefined) || parameters.length !== 0) throw new Error('--stdin cannot be combined with arguments or operation options.');
          stdin = await Bun.stdin.text();
          if (entry.command![1] !== 'unit') {
            const held: unknown = JSON.parse(stdin);
            if (held === null || typeof held !== 'object' || Array.isArray(held)) throw new Error('--stdin requires one JSON object.');
            input = held as Record<string, unknown>;
          }
        } else {
          if (entry.command![1] === 'unit') throw new Error('Supply --stdin with one JSON request.');
          for (const [index, arg] of args.entries()) {
            const given = values[index] as string | string[] | undefined;
            if (arg.required && (given === undefined || Array.isArray(given) && given.length === 0)) throw new Error(`Supply ${arg.name}${entry.stdin ? ' or --stdin' : ''}.`);
            if (given !== undefined) setInput(input, arg.path ?? [arg.name], (Array.isArray(given) ? given : cliValue(given, arg.type)));
          }
          if (entry.stdin && variants.length === 1 && args.length > 0 && args.every(arg => arg.required !== true)
            && args.every((_, index) => values[index] === undefined) && parameters.length === 0) {
            throw new Error(`Supply ${args[0]!.name}, one of its filter options, or --stdin.`);
          }
          for (const option of parameters) {
            const given = options[option.name]!;
            setInput(input, option.path ?? [option.name], Array.isArray(given) ? option.type === 'assignments' ? assignments(given, optionFlag(option.name)) : option.repeatJson ? given.map(word => JSON.parse(word)) : given : cliValue(given, option.type));
          }
          if (entry.stdinText !== undefined) input[entry.stdinText] = process.stdin.isTTY ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await Bun.stdin.arrayBuffer());
          if (entry.fileArgument !== undefined) {
            const file = resolve(String(input[entry.fileArgument]));
            input[entry.fileArgument] = file;
            input.content = await withSpan('fs.read', { 'file.path': file }, async span => {
              const bytes = await Bun.file(file).arrayBuffer();
              span.setAttribute('file.bytes', bytes.byteLength);
              return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            });
          }
        }
      } catch (error) {
        const hint = `Run madarch ${entry.command!.join(' ')} --help.`;
        printAnswer(failure('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error), undefined, false, hint).answer, options.json === true);
        if (entry.textOutput && !options.json) console.error(hint);
        accept(2);
        return;
      }
      const selected = value === undefined && variants.length > 1 ? variants[0]! : entry;
      const validLocation = parseLocationOptions(options);
      const pathValues = new Map<string, string>();
      for (const segment of selected.path?.split('/') ?? []) {
        if (!segment.startsWith(':')) continue;
        const key = segment.slice(1);
        const value = selected.command![1] === 'unit'
          ? (key === 'run' ? process.env.MADARCH_RUN_ID : process.env.MADARCH_UNIT_ID) : input[key];
        const schema = audience === 'attempt' && key === 'unit' ? attemptUnitPathValue : operationPathValue;
        const parsed = schema.safeParse(value);
        if (!parsed.success) {
          printAnswer(failure('INVALID_ARGUMENT', parsed.error.issues[0]!.message, '/' + key).answer, options.json === true);
          accept(2);
          return;
        }
        pathValues.set(key, encodeURIComponent(parsed.data));
      }
      const wireInput = Object.fromEntries(Object.entries(input).filter(([name]) => !pathValues.has(name)));
      // The attempt listener validates against the live command contract and records refusals for replay.
      const operationInput = selected.method === undefined || selected.method === 'GET' || selected.permission === 'author' || selected.permission === 'work' || selected.permission === 'access'
        ? input : wireInput;
      const validated = audience === 'published' ? selected.input.safeParse(operationInput) : undefined;
      const authorship = selected.method === 'GET' ? undefined : suppliedAuthorship(input);
      const invalid = validLocation.error?.issues[0] ?? validated?.error?.issues[0];
      if (authorship !== undefined || invalid !== undefined) {
        printAnswer(failure('INVALID_ARGUMENT', authorship === undefined ? invalid!.message : 'The server derives authorship from the credential.',
          authorship === undefined ? issuePath(invalid!) : '/' + authorship).answer, options.json === true);
        accept(2);
        return;
      }
      accept(await withSpan('cli.operation', { 'operation.id': selected.id }, () => selected.method === undefined || options.local
        ? localRequest(selected, options, input)
        : request(selected, options, operationPath(selected.path!, key => pathValues.get(key)!), wireInput, argv, stdin)));
    });
  }
}
