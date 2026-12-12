import type { Command } from 'commander';
import { basename, resolve } from 'node:path';
import { productWikiBase } from '../knowledge/addresses.js';
import { failure, type HttpProjection, type Operation } from '../operations/contract.js';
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
  local?: boolean;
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

async function request(entry: Operation, http: HttpProjection, options: LocationOptions, input: Record<string, unknown>, argv: readonly string[]): Promise<number> {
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
    url.pathname = base + operationPath(http.path, key => {
      pathNames.add(key);
      return encodeURIComponent(String(input[key]));
    });
    if (http.method === 'GET') {
      for (const [key, value] of Object.entries(input)) {
        if (pathNames.has(key)) continue;
        const type = http.query?.[key];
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
    if (token !== undefined) {
      headers.set('authorization', `Bearer ${token}`);
      headers.set('x-madarch-argv', Buffer.from(JSON.stringify(argv), 'utf8').toString('base64url'));
    }
    if (http.method === 'POST') headers.set('content-type', 'application/json');
    response = await withSpan('cli.operation.request', { 'operation.id': entry.id }, () => fetch(url, {
      method: http.method, headers, redirect: 'error',
      ...(http.method === 'POST' ? { body: JSON.stringify(input) } : {}),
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

async function localRequest(entry: Operation, options: LocationOptions, input: unknown): Promise<number> {
  let result;
  try {
    if (process.env.MADARCH_RUN_TOKEN !== undefined) {
      result = failure('OPERATION_UNAVAILABLE', 'Local operations are unavailable during a fill attempt.');
    } else {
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
    }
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
  root.description(name === 'graph' ? 'Read the product graph and pinned source text'
    : name === 'plugin' ? 'Check and run local extraction plugins' : 'Discover the operation contract');
  const commands = new Map<Command, Operation[]>();
  for (const entry of operations.filter(entry => entry.cli?.command[0] === name)) {
    let command = root;
    for (const word of entry.cli!.command.slice(1)) command = command.commands.find(child => child.name() === word) ?? command.command(word);
    const variants = commands.get(command) ?? [];
    variants.push(entry);
    commands.set(command, variants);
  }
  if (!commands.has(root)) root.action(() => root.outputHelp());
  for (const [command, variants] of commands) {
    const entry = variants.find(variant => variant.cli!.argument !== undefined) ?? variants[0]!;
    const cli = entry.cli!;
    const argument = cli.argument;
    command.description(entry.help).addHelpText('after', `\nExample:\n  ${entry.example}`)
      .option('--json', 'Print the JSON response');
    if (entry.http !== undefined) command.option('--product <folder>', 'Product folder (defaults to the current folder)')
      .option('--home <folder>', 'Products home for local daemon discovery')
      .option('--api-url <url>', 'HTTP base URL of the product');
    if (entry.audiences.includes('local') && entry.http !== undefined) command.option('--local', 'Discover local operator commands');
    if (cli.stdin) command.option('--stdin', 'Read one JSON request from standard input');
    if (argument !== undefined) command.argument(`[${argument.name}]`, argument.help);
    for (const option of cli.options ?? []) {
      const flag = Array.from(option.name, letter => letter >= 'A' && letter <= 'Z' ? '-' + letter.toLowerCase() : letter).join('');
      const syntax = `--${flag}${option.type === 'boolean' ? '' : ' <value>'}`;
      if (option.repeatJson) command.option(syntax, option.help, (value: string, previous: string[] = []) => [...previous, value]);
      else command.option(syntax, option.help);
    }
    command.action(async (...values: unknown[]) => {
      const value = argument === undefined ? undefined : values[0] as string | undefined;
      const options = command.opts<LocationOptions & Record<string, string | boolean | string[]>>();
      const parameters = (cli.options ?? []).filter(option => options[option.name] !== undefined);
      let input: Record<string, unknown> = {};
      try {
        if (options.stdin) {
          if (value !== undefined || parameters.length !== 0) throw new Error('--stdin cannot be combined with arguments or operation options.');
          const held: unknown = JSON.parse(await Bun.stdin.text());
          if (held === null || typeof held !== 'object' || Array.isArray(held)) throw new Error('--stdin requires one JSON object.');
          input = held as Record<string, unknown>;
        } else {
          if (argument?.required && value === undefined) throw new Error(`Supply ${argument.name} or --stdin.`);
          if (argument !== undefined && value !== undefined) setInput(input, argument.path ?? [argument.name], cliValue(value, argument.type));
          for (const option of parameters) {
            const optionValue = options[option.name]!;
            const decoded = Array.isArray(optionValue) ? optionValue.map(word => {
              try { return JSON.parse(word); }
              catch { throw new Error('--unit requires a JSON unit object.'); }
            }) : cliValue(optionValue, option.type);
            setInput(input, option.path ?? [option.name], decoded);
          }
        }
      } catch (error) {
        printAnswer(failure('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error)).answer as GraphAnswer, options.json === true);
        accept(2);
        return;
      }
      const selected = value === undefined && variants.length > 1 ? variants[0]! : entry;
      accept(await withSpan('cli.operation', { 'operation.id': selected.id }, () => selected.http === undefined || options.local
        ? localRequest(selected, options, input) : request(selected, selected.http, options, input, argv)));
    });
  }
}
