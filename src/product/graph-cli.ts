import { z } from 'zod';
import type { Command } from 'commander';
import { basename, resolve } from 'node:path';
import { productWikiBase } from '../knowledge/addresses.js';
import { failure, type Operation } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { operations } from '../operations/registry.js';
import { withSpan } from '../obs/trace.js';
import { daemonUrl } from './daemon.js';
import { productsHome } from './home.js';
import { productInHome } from './list.js';

interface LocationOptions {
  product?: string;
  home?: string;
  apiUrl?: string;
  json?: boolean;
  stdin?: boolean;
}

interface GraphAnswer {
  data?: {
    kinds?: { kind: string; label: string; count: number }[];
    hits?: { ref: { uid: string }; kind: string; label: string }[];
    entities?: { ref: { uid: string }; identity: { kind: string }; label: string }[];
    text?: string;
  };
  error?: { message: string; path?: string };
  _meta?: { ignored_arguments?: { path: string; value: string }[]; truncated?: boolean };
}

function printAnswer(answer: GraphAnswer, json: boolean): void {
  if (json) { console.log(JSON.stringify(answer)); return; }
  if (answer.error !== undefined) {
    console.error(`${answer.error.message}${answer.error.path === undefined ? '' : ` (${answer.error.path})`}`);
    return;
  }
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

function operationUrl(options: LocationOptions, productRoute?: string): URL {
  const scoped = process.env.MADARCH_RUN_TOKEN !== undefined;
  const endpoint = scoped ? process.env.MADARCH_API_URL : options.apiUrl ?? process.env.MADARCH_API_URL;
  const local = endpoint === undefined ? daemonUrl({ home: options.home }) : undefined;
  if (endpoint === undefined && local === undefined) throw new Error('No madarch daemon is running for this products home. Run madarch start.');
  const url = new URL(endpoint ?? local!);
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('The API URL must be an HTTP or HTTPS product address without credentials, query or fragment.');
  }
  if (scoped && (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/')) {
    throw new Error('The fill endpoint must be HTTP on 127.0.0.1.');
  }
  if (local !== undefined && productRoute !== undefined) url.pathname = productRoute;
  return url;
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

async function request(entry: Operation, options: LocationOptions, input: Record<string, unknown>): Promise<number> {
  let productRoute: string | undefined;
  if (process.env.MADARCH_RUN_TOKEN === undefined && (options.apiUrl ?? process.env.MADARCH_API_URL) === undefined) {
    const folder = resolve(options.product ?? process.cwd());
    const home = resolve(productsHome(process.env, options.home));
    const product = productInHome(folder, home);
    if (product === undefined) {
      printAnswer(failure('OPERATION_UNAVAILABLE', `The folder ${JSON.stringify(folder)} is not a product in ${JSON.stringify(home)}.`, '/product').answer as GraphAnswer, options.json === true);
      return 2;
    }
    productRoute = productWikiBase(basename(product.folder));
  }
  let response: Response;
  try {
    const url = operationUrl(options, productRoute);
    const pathNames = new Set<string>();
    const base = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    url.pathname = base + operationPath(entry.path, key => {
      pathNames.add(key);
      return encodeURIComponent(String(input[key]));
    });
    if (entry.method === 'GET') {
      for (const [key, value] of Object.entries(input)) {
        if (pathNames.has(key)) continue;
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
    const token = process.env.MADARCH_RUN_TOKEN;
    if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
    if (entry.method === 'POST') headers.set('content-type', 'application/json');
    response = await withSpan('cli.operation.request', { 'operation.id': entry.id }, () => fetch(url, {
      method: entry.method, headers, redirect: 'error',
      ...(entry.method === 'POST' ? { body: JSON.stringify(input) } : {}),
    }));
  } catch (error) {
    printAnswer(failure('OPERATION_UNAVAILABLE', error instanceof Error ? error.message : String(error)).answer as GraphAnswer, options.json === true);
    return 1;
  }
  const responseValue = await response.json().catch(() => undefined) as GraphAnswer | undefined;
  if (responseValue === undefined || (!response.ok && typeof responseValue?.error?.message !== 'string')) {
    printAnswer(failure('OPERATION_UNAVAILABLE', `The API did not return an operation response (HTTP ${response.status}). Check the product address.`).answer as GraphAnswer, options.json === true);
    return 1;
  }
  printAnswer(responseValue, options.json === true);
  return response.ok ? 0 : response.status >= 500 ? 1 : 2;
}

/** The top-level keys a `--stdin` request takes, read from the registry's own input schema. */
function stdinKeys(entry: Operation): string[] {
  try {
    const schema = z.toJSONSchema(entry.input, { io: 'input' }) as { properties?: Record<string, unknown> };
    return Object.keys(schema.properties ?? {});
  } catch {
    return [];
  }
}

function stdinHelp(entry: Operation): string {
  const keys = stdinKeys(entry);
  return keys.length === 0 ? 'Read one JSON request from standard input'
    : `Read one JSON request from standard input (top-level keys: ${keys.join(', ')})`;
}

export function configureOperationCommands(root: Command, name: string, accept: (exit: number) => void): void {
  root.description(name === 'graph' ? 'Read the product graph and pinned source text' : 'Discover the operation contract');
  const commands = new Map<Command, Operation[]>();
  for (const entry of operations.filter(entry => entry.command[0] === name)) {
    let command = root;
    for (const word of entry.command.slice(1)) command = command.commands.find(child => child.name() === word) ?? command.command(word);
    const variants = commands.get(command) ?? [];
    variants.push(entry);
    commands.set(command, variants);
  }
  if (!commands.has(root)) root.action(() => root.outputHelp());
  for (const [command, variants] of commands) {
    const entry = variants.find(variant => variant.argument !== undefined) ?? variants[0]!;
    const argument = entry.argument;
    command.description(entry.help).addHelpText('after', `\nExample:\n  ${entry.example}`)
      .option('--product <folder>', 'Product folder (defaults to the current folder)')
      .option('--home <folder>', 'Products home for local daemon discovery')
      .option('--api-url <url>', 'HTTP base URL of the product')
      .option('--json', 'Print the JSON response');
    if (entry.stdin) command.option('--stdin', stdinHelp(entry));
    if (argument !== undefined) command.argument(`[${argument.name}]`, argument.help);
    for (const option of entry.options ?? []) {
      const flag = Array.from(option.name, letter => letter >= 'A' && letter <= 'Z' ? '-' + letter.toLowerCase() : letter).join('');
      command.option(`--${flag}${option.type === 'boolean' ? '' : ' <value>'}`, option.help);
    }
    command.action(async (...values: unknown[]) => {
      const value = argument === undefined ? undefined : values[0] as string | undefined;
      const options = command.opts<LocationOptions & Record<string, string | boolean>>();
      const parameters = (entry.options ?? []).filter(option => options[option.name] !== undefined);
      let input: Record<string, unknown> = {};
      try {
        if (options.stdin) {
          if (value !== undefined || parameters.length !== 0) throw new Error('--stdin cannot be combined with arguments or operation options.');
          const held: unknown = JSON.parse(await Bun.stdin.text());
          if (held === null || typeof held !== 'object' || Array.isArray(held)) throw new Error('--stdin requires one JSON object.');
          input = held as Record<string, unknown>;
        } else {
          if (variants.length === 1 && value === undefined && parameters.length === 0 && argument !== undefined && !argument.required) {
            throw new Error(`Supply ${argument.name}, one of its filter options, or --stdin.`);
          }
          if (argument?.required && value === undefined) throw new Error(`Supply ${argument.name} or --stdin.`);
          if (argument !== undefined && value !== undefined) setInput(input, argument.path ?? [argument.name], cliValue(value, argument.type));
          for (const option of parameters) setInput(input, option.path ?? [option.name], cliValue(options[option.name]!, option.type));
        }
      } catch (error) {
        printAnswer(failure('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error)).answer as GraphAnswer, options.json === true);
        accept(2);
        return;
      }
      const selected = value === undefined && variants.length > 1 ? variants[0]! : entry;
      accept(await withSpan('cli.operation', { 'operation.id': selected.id }, () => request(selected, options, input)));
    });
  }
}
