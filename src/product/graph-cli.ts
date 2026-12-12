import type { Command } from 'commander';
import { basename, resolve } from 'node:path';
import { productWikiBase } from '../knowledge/addresses.js';
import { failure, type HttpProjection, type WireType as OperationWireType, type Operation } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { operations } from '../operations/registry.js';
import type { WorkImportReport } from '../operations/work.js';
import { withSpan } from '../obs/trace.js';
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
}

interface GraphAnswer {
  data?: {
    kinds?: { kind: string; label: string; count: number }[];
    hits?: { ref: { uid: string }; kind: string; label: string }[];
    entities?: { ref: { uid: string }; identity: { kind: string }; label: string }[];
    text?: string;
  };
  error?: { code?: string; message: string; path?: string };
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

function assignments(entries: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    const name = entry.slice(0, equals);
    if (equals <= 0 || Object.hasOwn(result, name)) throw new Error('--field requires a unique name=value.');
    const value = entry.slice(equals + 1);
    try { result[name] = JSON.parse(value); }
    catch { result[name] = value; }
  }
  return result;
}

function decodedOption(value: string | boolean | string[], type: OperationWireType, repeatJson: boolean): unknown {
  if (!Array.isArray(value)) return cliValue(value, type);
  if (type === 'assignments') return assignments(value);
  if (!repeatJson) return value;
  return value.map(word => {
    try { return JSON.parse(word); }
    catch { throw new Error('--unit requires a JSON unit object.'); }
  });
}

async function request(entry: Operation, http: HttpProjection, options: LocationOptions, input: Record<string, unknown>, argv: readonly string[]): Promise<number> {
  let productRoute: string | undefined;
  if (process.env.MADARCH_RUN_TOKEN === undefined && (options.apiUrl ?? process.env.MADARCH_API_URL) === undefined) {
    const folder = resolve(options.product ?? process.cwd());
    const home = resolve(productsHome(process.env, options.home));
    let product = productInHome(folder, home);
    if (product === undefined && (entry.cli?.command[0] === 'entity' || entry.cli?.command[0] === 'work')) {
      const located = whereAmI({ folder });
      if (located.outcome !== 'none' && located.outcome !== 'refused') product = productInHome(located.product, home);
    }
    if (product === undefined) {
      printAnswer(failure('OPERATION_UNAVAILABLE', `The folder ${JSON.stringify(folder)} is not a product in ${JSON.stringify(home)}.`, '/product').answer as GraphAnswer, options.json === true);
      return 2;
    }
    productRoute = productWikiBase(basename(product.folder));
  }
  for (const segment of http.path.split('/')) {
    if (!segment.startsWith(':')) continue;
    const name = segment.slice(1);
    const value = input[name];
    if (typeof value !== 'string' || value === '' || value === '.' || value === '..') {
      printAnswer(failure('INVALID_ARGUMENT', `Supply a valid ${name} for the URL path.`, '/' + name).answer, options.json === true);
      return 2;
    }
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
    if (http.method !== 'GET') headers.set('content-type', 'application/json');
    response = await withSpan('cli.operation.request', { 'operation.id': entry.id }, () => fetch(url, {
      method: http.method, headers, redirect: 'error',
      ...(http.method === 'GET' ? {} : { body: JSON.stringify(Object.fromEntries(Object.entries(input).filter(([key]) => !pathNames.has(key)))) }),
    }));
  } catch (error) {
    printAnswer(failure('OPERATION_UNAVAILABLE', error instanceof Error ? error.message : String(error)).answer as GraphAnswer, options.json === true);
    return 1;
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
  } else {
    printAnswer(responseValue, options.json === true, entry.cli?.command[0] === 'graph' || entry.cli?.command[0] === 'describe');
  }
  if (!response.ok) {
    const code = error?.code;
    if (entry.cli?.command[0] === 'work') {
      if (code === 'CONFLICT') return 3;
      if (code === 'WORK_REFUSED') return 4;
      if (code === 'RESERVATION_REFUSED') return 5;
      if (code === 'FORBIDDEN') return 1;
    }
    return response.status >= 500 ? 1 : 2;
  }
  if (entry.id === 'work.import-beads' && (responseValue as WorkImportReport).ok === false) return 2;
  if (entry.id === 'entity.import' && ((responseValue as { errors?: unknown[] }).errors?.length ?? 0) > 0) return 2;
  return 0;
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
  root.description(({ graph: 'Read the product graph and pinned source text', describe: 'Discover the operation contract', entity: 'List and author entities', work: 'List, author and reserve work', plugin: 'Check and run local extraction plugins' } as Record<string, string>)[name] ?? name);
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
    const args = [argument, cli.trailingArgument].filter(arg => arg !== undefined);
    for (const arg of args) command.argument(`[${arg.name}]`, arg.help);
    for (const option of cli.options ?? []) {
      const flag = Array.from(option.name, letter => letter >= 'A' && letter <= 'Z' ? '-' + letter.toLowerCase() : letter).join('');
      const spelling = `--${flag}${option.type === 'boolean' ? '' : ' <value>'}`;
      if (option.repeat || option.repeatJson) command.option(spelling, option.help, (value: string, prior: string[]) => [...prior, value], []);
      else command.option(spelling, option.help);
    }
    command.action(async (...values: unknown[]) => {
      const value = argument === undefined ? undefined : values[0] as string | undefined;
      const options = command.opts<LocationOptions & Record<string, string | boolean | string[]>>();
      const parameters = (cli.options ?? []).filter(option => {
        const value = options[option.name];
        return value !== undefined && (!Array.isArray(value) || value.length > 0);
      });
      let input: Record<string, unknown> = {};
      try {
        if (options.stdin) {
          if (args.some((_, index) => values[index] !== undefined) || parameters.length !== 0) throw new Error('--stdin cannot be combined with arguments or operation options.');
          const held: unknown = JSON.parse(await Bun.stdin.text());
          if (held === null || typeof held !== 'object' || Array.isArray(held)) throw new Error('--stdin requires one JSON object.');
          input = held as Record<string, unknown>;
        } else {
          for (const [index, arg] of args.entries()) {
            const given = values[index] as string | undefined;
            if (arg.required && given === undefined) throw new Error(`Supply ${arg.name}${cli.stdin ? ' or --stdin' : ''}.`);
            if (given !== undefined) setInput(input, arg.path ?? [arg.name], cliValue(given, arg.type));
          }
          for (const option of parameters) {
            const given = options[option.name]!;
            setInput(input, option.path ?? [option.name], decodedOption(given, option.type, option.repeatJson === true));
          }
          if (cli.stdinText !== undefined) input[cli.stdinText] = process.stdin.isTTY ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await Bun.stdin.arrayBuffer());
          if (cli.fileArgument !== undefined) {
            const file = resolve(String(input[cli.fileArgument]));
            input[cli.fileArgument] = file;
            input.content = await withSpan('fs.read', { 'file.path': file }, async span => {
              const bytes = await Bun.file(file).arrayBuffer();
              span.setAttribute('file.bytes', bytes.byteLength);
              return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            });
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
