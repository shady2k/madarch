import { startupChildEnv } from '../obs/startup-context.js';
import { startupBegin, withStartupRole } from '../obs/log.js';
/**
 * The `madarch` command's parsing and printing (`scripts/madarch.ts` is the
 * entry point; docs/changes/draft-product/capabilities/product-repository.md
 * and the lifecycle commands of feature madarch-525o). This module parses the
 * arguments with Commander, calls the draft library or the lifecycle module for
 * the lifecycle, and decides only the exit code and the stream: 0 when the work
 * is done, 2 when an argument, a product folder, a manifest or the products
 * home cannot be used, 1 when a step failed (git refused) — the library's
 * `refused` and `failed` carry the message, printed whole on standard error.
 * Facts go to standard output, one per line.
 */
import { withSpan, withSpanSync } from '../obs/trace.js';
import { withDaemonStorePreparation, publishStoreOwner, requestStorePreparation, withStorePreparationOwner } from './store-preparation.js';
import { roleWordOf } from './role-word.js';
import { selfCommand } from './self-command.js';
import { MANIFESTS_GUIDE } from './guides.js';
import { commandLanguage, rememberedLanguage, type CommandLanguage } from './command-language.js';
import { wikiWords } from './wiki-words.js';
import { stopChildWithin } from './child-stop.js';
import { Command, CommanderError, Option } from 'commander';
import { fillCommandNames, registerFillCommands } from './fill-cli.js';
import { configureGraphCommand, type OpenGraphStore } from './graph-cli.js';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { STARTER_TEMPLATES, starterTemplateIds, starterTemplateOf, templateMenuLines } from '../knowledge/starter-templates.js';
import { listProducts, type ProductList } from './list.js';
import { runningVersion } from './version.js';
import { startDaemon, stopDaemon, daemonStatus, serveDaemon, ensureDaemon, daemonUrl, daemonIsRunning } from './daemon.js';
import { API } from '../knowledge/addresses.js';
import type { ResetPlan } from '../knowledge/reset.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../product/store.js';
import { upgrade, type UpgradeOptions } from './upgrade.js';
import { machineOpener, type Opener, type ServeEnv } from '../product-wiki/serve.js';
import type { LifecycleOutcome, RepoConnectMode } from './lifecycle.js';
import { readProduct } from './manifest.js';
import { runGit } from './git.js';
import { productsHome, shellWord, type DraftEnv } from './home.js';
import { readSlowRequests, readTraceReport, renderTraceReport } from '../obs/trace-report.js';
import { readFillProgress, type FillProgress } from '../obs/progress.js';

/** The compact command list shown after context-aware first-run guidance. */
const SHORT_HELP = [
  'madarch — start a product and open its wiki',
  '',
  'Start:',
  '  init      Create a product, connect any Git checkout and open its wiki',
  '',
  'Work with a product:',
  '  list      List products',
  '  repo add  Connect a code repository',
  '  rename    Rename a product',
  '  remote    Set a product remote',
  '  clone     Clone a product',
  "  bootstrap Clone a product's code repositories",
  '  entity    Create, show, update, delete or list authored entities',
  '  fill      Fill this product wiki from its connected code repositories',
  '',
  'Server:',
  '  start     Start one background server for every product',
  '  stop      Stop the background server',
  '  status    Show it: address, pid, uptime, products',
  '',
  'Tools:',
  "  work      List, author and reserve work in the product graph",
  "  graph     Read the product graph: schema, search, show or text",
  '  plugin    Check a plugin in the sandbox, or run it on a repository',
  '',
  'Other:',
  '  version   Show the version',
  '  upgrade   Upgrade madarch',
  '  reset     Start a product\'s knowledge over',
  '',
  'Run madarch <command> --help for details.',
].join('\n');

function commandHelp(command: string): string {
  const spec = COMMANDS[command];
  if (spec === undefined) return `madarch ${command} is a command group.\nUse madarch repo add --help for its command.`;
  if (command === 'fill') {
    // The fill's own usage: the probe is part of it, and it takes no agent of its own (the product's fill runs the
    // stages its workflow names; an agent's choice belongs to the wiki's wizard).
    return [
      'usage: madarch fill [--product <folder>] [--home <folder>] [--entity <kind>]... [--vertex <entity id>] [--workers <n>] [--agent <id>] [--token-cap <n>] [--max-units <n>] [--retries <n>] [--json] [--probe-acp]',
      '',
      'Options:',
      '  --home <folder>       Products home',
      '  --product <folder>    Product folder',
      '  --entity <kind>       Fill this kind and its transitive derives-from prerequisites only; repeat it',
      '  --vertex <entity id>  Rewrite only this one entity, such as doc.term:Fill',
      '  --workers <n>         Units the run holds in hand at once (16 by default)',
      '  --agent <id>          Fill every field no plugin fills with this agent; a fill that needs one and has none stops before a unit runs',
      '  --token-cap <n>       Stop this smoke run when observed usage exceeds n tokens, including cache reads; a turn may report usage only when it ends',
      '  --max-units <n>       Plan at most n units, every stage together; a plan that stops at the bound ends the run partial and names it',
      '  --retries <n>         Attempts one generation of a unit gets (2 by default); 0 gives exactly one',
      '  --json                Print one object of machine-readable facts',
      '  --probe-acp           Report the agents on this machine that speak the Agent Client Protocol, and fill nothing',
      '',
      'Example: madarch fill --entity doc.term   (the glossary terms, with the files they read)',
      '',
      `Live fill commands: ${fillCommandNames()}`,
      'Run madarch fill <command> --help for its JSON input and output.',
    ].join('\n');
  }
  const positionals = command === 'repo' ? ' add <name> <url>' : command === 'catalogue' ? ' update' : spec.positionals.length === 0 ? '' : ` ${spec.positionals.map((word) => word.endsWith('?') ? `[${word.slice(0, -1)}]` : `<${word}>`).join(' ')}`;
  const flags: string[] = [];
  if (spec.flags.home) flags.push('  --home <folder>       Products home');
  if (spec.flags.product) flags.push('  --product <folder>    Product folder');
  if (spec.flags.port) {
    flags.push('  --port <n>            Wiki port (default 4180)');
    // The commands that serve through the products home's one server
    // say whose port it is: the server was started on it, and a command that
    // names another is told so rather than served elsewhere.
    if (['init', 'start'].includes(command)) flags.push("                        the products home's server names the port it starts on; one it does not keep is reported, not ignored");
  }
  if (spec.flags.host) flags.push('  --host <address>      Wiki bind address (default 127.0.0.1)');
  if (spec.flags.open) flags.push('  --no-open             Do not open a browser');
  if (spec.flags.template) {
    flags.push(`  --template <id>       The starter template the product is made from: ${STARTER_TEMPLATES.map((template) => `${template.id} (${template.title.en})`).join(', ')}`);
    flags.push('                        Without it a terminal asks; without a terminal, no manifest is copied');
  }
  if (spec.flags.source) flags.push('  --source <path>       Local Git checkout to connect');
  if (spec.flags.mode) flags.push('  --mode <mode>         link, move or clone the checkout');
  if (spec.flags.branch) flags.push('  --branch <name>       Branch to clone');
  if (spec.flags.run) flags.push('  --run <id>            The run to plan (one built from this moment by default)');
  if (spec.flags.workers) flags.push('  --workers <n>         Units the run holds in hand at once (16 by default, 1 through 64)');
  if (spec.flags.yes) flags.push('  --yes                 Confirm without prompting');
  if (spec.flags.json) flags.push('  --json                Print machine-readable facts');
  const usage = `madarch ${command}${positionals}${command === 'repo' ? ' [--source <path>] [--mode <link|move|clone>] [--branch <name>] [--product <folder>]' : ''}`;
  return [`usage: ${usage}`, '', ...(flags.length ? ['Options:', ...flags] : []), '', `Example: ${usage.split(' [')[0]}`].join('\n');
}

async function whereHelp(): Promise<string> {
  const { whereAmI } = await import('./lifecycle.js');
  const context = whereAmI({ folder: process.cwd() });
  const home = process.env.MADARCH_HOME?.trim() || '~/madarch/products';
  if (context.outcome === 'product') {
    const product = readProduct(context.product);
    if (product.ok) return `This is the product ${product.product.name}. Open its wiki: madarch start. Product documents are Markdown files in docs/; write them by hand or with any agent, or let an agent set them up with the shady2k-skills set.\nProducts live in ${home}.`;
  }
  if (context.outcome === 'none') {
    const git = runGit(process.cwd(), ['rev-parse', '--show-toplevel']);
    if (git.ok) return `This folder is a git repository. To start a product around it: madarch init\nProducts live in ${home}.`;
  }
  return `Start a product: madarch init [folder]\nProducts live in ${home}.`;
}



/** One subcommand's argument surface, whole: what it takes, and nothing else. */
interface CommandSpec {
  /** The positional words it takes, in order; a trailing ? marks an optional word. */
  positionals: readonly string[];
  /** The flags it takes, beside the ones they both share. */
  flags: { home: boolean; product: boolean; port: boolean; open: boolean; branch: boolean; yes: boolean; source?: boolean; mode?: boolean; host?: boolean; run?: boolean; workers?: boolean; store?: boolean; probe?: boolean; agent?: boolean; tokenCap?: boolean; entity?: boolean; vertex?: boolean; template?: boolean; slow?: boolean; json?: boolean; maxUnits?: boolean; retries?: boolean };
}

/** The specs the subcommands answer to, whole. */
export const COMMANDS: Record<string, CommandSpec> = {
  start: { positionals: [], flags: { home: true, product: false, port: true, open: false, branch: false, yes: false, host: true } },
  stop: { positionals: [], flags: { home: true, product: false, port: false, open: false, branch: false, yes: false } },
  status: { positionals: [], flags: { home: true, product: false, port: false, open: false, branch: false, yes: false } },
  'daemon-serve': { positionals: [], flags: { home: true, product: false, port: true, open: false, branch: false, yes: false, host: true } },
  // One product's knowledge store, filled by the one orchestrator (decision 0033, item 1): the same fill the
  // wiki's button starts, over the store the wiki reads. It serves nothing and takes no agent.
  fill: { positionals: [], flags: { json: true, home: true, product: true, port: false, open: false, branch: false, yes: false, workers: true, probe: true, agent: true, tokenCap: true, entity: true, vertex: true, maxUnits: true, retries: true } },
  graph: { positionals: [], flags: { home: false, product: false, port: false, open: false, branch: false, yes: false } },
  // Where the time went, read from a run's trace and nothing else (madarch-8bdc.2.5, item 2).
  trace: { positionals: [], flags: { home: true, product: false, port: false, open: false, branch: false, yes: false, store: true, run: true, slow: true } },
  init: { positionals: ['folder?'], flags: { json: true, home: true, product: false, port: true, open: true, branch: false, yes: false, template: true } },
  list: { positionals: [], flags: { json: true, home: true, product: false, port: false, open: false, branch: false, yes: false } },
  rename: { positionals: ['name'], flags: { home: false, product: true, port: false, open: false, branch: false, yes: false } },
  remote: { positionals: ['url'], flags: { home: false, product: true, port: false, open: false, branch: false, yes: false } },
  repo: { positionals: ['verb', 'name', 'url'], flags: { home: false, product: true, port: false, open: false, branch: true, yes: false, source: true, mode: true } },
  // Writes the starter rules a product's manifest does not declare (ALX-3472): a rule the engine gained reaches a
  // product that already existed only through the product's own file, and this is that path made explicit.
  catalogue: { positionals: ['verb'], flags: { home: false, product: true, port: false, open: false, branch: false, yes: false } },
  bootstrap: { positionals: [], flags: { home: false, product: true, port: false, open: false, branch: false, yes: false } },
  clone: { positionals: ['url'], flags: { home: true, product: false, port: false, open: false, branch: false, yes: false } },
  version: { positionals: [], flags: { home: false, product: false, port: false, open: false, branch: false, yes: false } },
  upgrade: { positionals: [], flags: { home: false, product: false, port: false, open: false, branch: false, yes: true } },
  reset: { positionals: ['product'], flags: { home: true, product: false, port: false, open: false, branch: false, yes: true } },
};

/** One subcommand's parsed words and options. */
interface Parsed {
  /** The positional words in the order the spec names them; empty where none stand. */
  words: readonly string[];
  home: string | undefined;
  product: string | undefined;
  port: number | undefined;
  open: boolean;
  branch: string | undefined;
  yes: boolean;
  source: string | undefined;
  mode: RepoConnectMode | undefined;
  host: string | undefined;
  run: string | undefined;
  workers: number | undefined;
  store: string | undefined;
  probe: boolean;
  agent: string | undefined;
  tokenCap?: number;
  /** `--max-units`: the most units this run plans, every stage together (madarch-huq3.2). */
  maxUnits?: number;
  /** `--retries`: the attempts one generation of a unit gets; 0 gives exactly one (madarch-huq3.2). */
  retries?: number;
  /** `--entity`, repeated: the kinds a selective fill was asked for (madarch-stm0.6). */
  entities?: readonly string[];
  /** `--vertex`: the one entity a vertex fill rewrites, as `<kind>:<key values>`. */
  vertex?: string;
  /** `--template`: the starter template `init` makes the product from. */
  template?: string;
  slow?: boolean | string;
  json: boolean;
}

const OPTIONS = {
  home: '--home <folder>',
  product: '--product <folder>',
  port: '--port <n>',
  host: '--host <address>',
  open: '--no-open',
  branch: '--branch <name>',
  source: '--source <path>',
  mode: '--mode <mode>',
  run: '--run <id>',
  workers: '--workers <n>',
  store: '--store <folder>',
  probe: '--probe-acp',
  agent: '--agent <id>',
  tokenCap: '--token-cap <n>',
  maxUnits: '--max-units <n>',
  retries: '--retries <n>',
  entity: '--entity <kind>',
  vertex: '--vertex <uid>',
  template: '--template <id>',
  yes: '--yes',
  json: '--json',
} satisfies Partial<Record<keyof CommandSpec['flags'], string>>;

const NO_VALUE = new Map([
  ['--yes', 'it answers the prompt the command would ask'],
  ['--probe-acp', 'it reports the agents on this machine'],
  ['--no-open', 'it says whether the browser is opened'],
]);

class CliRefusal extends Error {
  constructor(message: string, readonly withHelp = true) { super(message); }
}

function printRefusal(message: string, withHelp = true): number {
  console.error(message);
  if (withHelp) console.error('run madarch --help for help');
  return 2;
}

/**
 * Keep source positions for diagnostics and protect single-dash operands and
 * the literal `--` from Commander's short-option and end-of-options grammar.
 */
function productCommandWords(given: readonly string[]) {
  const positions = new Map<string, number[]>();
  const indexes = new Map<string, number>();
  const values = new Map<string, string>();
  const words = given.map((raw, index) => {
    const token = `\0${index}`;
    if (!raw.startsWith('--')) {
      indexes.set(token, index);
      values.set(token, raw);
      return token;
    }
    const equals = raw.indexOf('=');
    const flag = equals < 0 ? raw : raw.slice(0, equals);
    const occurrences = positions.get(flag) ?? [];
    occurrences.push(index);
    positions.set(flag, occurrences);
    const word = equals >= 0 ? `${flag}=${token}` : raw === '--' ? `--${token}` : raw;
    if (!indexes.has(word)) indexes.set(word, index);
    if (equals >= 0) values.set(token, raw.slice(equals + 1));
    return word;
  });
  return { words, positions, indexes, values };
}

function checkedValue(name: string, value: string | undefined, flags: string): string | number | string[] {
  if (name === '--port' || name === '--workers') {
    const number = value === undefined ? Number.NaN : Number(value);
    const port = name === '--port';
    if (!Number.isInteger(number) || number < (port ? 0 : 1) || number > (port ? 65535 : 64)) {
      const rule = port ? 'a whole port number between 0 and 65535: the address is served at that port'
        : 'a whole number from 1 through 64: the fill holds that many units in hand';
      throw new CliRefusal(`${name} ${JSON.stringify(value ?? '')} is not ${rule}`);
    }
    return number;
  }
  if (name === '--token-cap' || name === '--max-units' || name === '--retries') {
    const least = name === '--retries' ? 0 : 1;
    const digits = value !== undefined && value !== '' && [...value].every(character => character >= '0' && character <= '9');
    const number = digits ? Number(value) : Number.NaN;
    if (!Number.isSafeInteger(number) || number < least || (name === '--token-cap' && value?.startsWith('0'))) {
      throw new CliRefusal(`command line:1: ${name} must be ${least === 1 ? 'a positive integer' : 'a whole number, 0 or more'}`, false);
    }
    return number;
  }
  const trimmed = value?.trim();
  if (trimmed === undefined) throw new CliRefusal(`${name} needs a value: ${flags}`);
  if (trimmed === '' || trimmed.startsWith('--')) {
    throw new CliRefusal(`${name} needs a value, not ${JSON.stringify(trimmed)}: ${flags}`);
  }
  if (name === '--mode' && trimmed !== 'link' && trimmed !== 'move' && trimmed !== 'clone') {
    throw new CliRefusal(`--mode ${JSON.stringify(trimmed)} is not a repository connection choice: choose link, move or clone`);
  }
  if (name === '--template' && starterTemplateOf(trimmed) === undefined) {
    throw new CliRefusal(`--template ${JSON.stringify(trimmed)} is not a starter template: choose ${starterTemplateIds().join(', ')}`);
  }
  if (name === '--entity') {
    const kinds = trimmed.split(',').map(kind => kind.trim()).filter(kind => kind !== '');
    if (kinds.length === 0) {
      throw new CliRefusal(`--entity ${JSON.stringify(value ?? '')} names no entity: it takes a kind the product's manifest declares, such as doc.term`);
    }
    return kinds;
  }
  return name === '--source' ? value! : trimmed;
}

function configureProductCommand(
  program: Command, name: string, spec: CommandSpec, given: readonly string[],
  input: ReturnType<typeof productCommandWords>, accept: (parsed: Parsed) => void,
  native?: { openGraphStore: OpenGraphStore; acceptExit: (exit: number) => void },
): void {
  const child = program.command(name);
  if (native !== undefined) {
    if (name === 'graph') configureGraphCommand(child, native.openGraphStore, native.acceptExit);
    else registerFillCommands(child);
    return;
  }
  child.helpOption(false).allowUnknownOption().allowExcessArguments();
  for (const word of spec.positionals) child.argument(word.endsWith('?') ? `[${word.slice(0, -1)}]` : `<${word}>`);
  const options = (Object.keys(OPTIONS) as (keyof typeof OPTIONS)[])
    .filter(key => spec.flags[key]).map(key => new Option(OPTIONS[key]));
  const flags = options.filter(option => option.long !== '--json')
    .map(option => option.long === '--no-open' ? option.long : `${option.long} <value>`).join(', ');
  const repeatable = new Set(['--entity', '--no-open', '--json']);
  let earliest: { index: number; refusal: CliRefusal } | undefined;
  const refuseAt = (index: number, refusal: CliRefusal) => {
    if (earliest === undefined || index < earliest.index) earliest = { index, refusal };
  };
  const validate = (index: number, flag: string, value: string | undefined) => {
    try { return checkedValue(flag, value, flags); }
    catch (error) {
      if (!(error instanceof CliRefusal)) throw error;
      refuseAt(index, error);
      return undefined;
    }
  };

  for (const declared of options) {
    const flag = declared.long!;
    // Optional at the lexer so an ensuing long option stays separate. The CLI
    // checks required values at their own position and can name that exact word.
    const option = declared.required ? new Option(declared.flags.replace('<', '[').replace('>', ']')) : declared;
    let seen = 0;
    let index = 0;
    child.on(`option:${option.name()}`, (value: unknown) => {
      index = input.positions.get(flag)?.[seen] ?? given.length;
      seen += 1;
      if (seen > 1 && !repeatable.has(flag)) {
        refuseAt(index, new CliRefusal(`repeated option "${given[index]}": ${flag.slice(2)} is given once`));
      } else if (declared.required && value === null) {
        validate(index, flag, given[index + 1]);
      }
    });
    if (declared.required) {
      option.argParser<string | number | string[] | undefined>((value, previous) => {
        const checked = validate(index, flag, input.values.get(value) ?? value);
        return Array.isArray(checked) ? [...(Array.isArray(previous) ? previous : []), ...checked] : checked;
      });
    }
    child.addOption(option);
  }

  function validatedWords(): string[] {
    const words: string[] = [];
    for (const token of child.args) {
      const index = input.indexes.get(token)!;
      const raw = given[index]!;
      if (token.startsWith('--')) {
        const flag = raw.split('=', 1)[0]!;
        const explanation = NO_VALUE.get(flag);
        if (explanation !== undefined && options.some(option => option.long === flag)) {
          const previous = input.positions.get(flag)?.[0] ?? index;
          refuseAt(index, new CliRefusal(flag !== '--no-open' && previous < index
            ? `repeated option "${raw}": ${flag.slice(2)} is given once`
            : `the ${flag} flag takes no value: ${explanation}`));
        } else {
          refuseAt(index, new CliRefusal(`unknown option "${raw}": the options are ${flags}`));
        }
        break;
      }
      if (words.length === spec.positionals.length) {
        refuseAt(index, new CliRefusal(`unexpected argument "${raw}": this subcommand takes ${spec.positionals.join(' ') || 'no words'}`));
        break;
      }
      words.push(raw);
    }
    if (earliest !== undefined) throw earliest.refusal;
    return words;
  }

  child.exitOverride(error => {
    if (error.code === 'commander.missingArgument') {
      validatedWords();
      const label = error.message.slice("error: missing required argument '".length, -1);
      throw new CliRefusal(`the ${label} is missing: this subcommand takes ${spec.positionals.join(' ')}`);
    }
    throw error;
  });
  child.action(() => {
    const words = validatedWords();
    const { probeAcp, entity, ...options } = child.opts<CommanderOptions>();
    accept({
      ...options, words,
      open: options.open ?? true, yes: options.yes ?? false, probe: probeAcp ?? false, json: options.json ?? false,
      ...(entity === undefined ? {} : { entities: entity }),
    });
  });
}

type CommanderOptions = Omit<Parsed, 'words' | 'open' | 'yes' | 'probe' | 'json' | 'entities'> & {
  open?: boolean; yes?: boolean; probeAcp?: boolean; json?: boolean; entity?: string[];
};

function usesNativeCommands(args: readonly string[]): boolean {
  return args[0] === 'graph' || args[0] === 'fill' && args[1] !== undefined && !args[1].startsWith('-');
}

async function openPublishedGraphStore(store: string): ReturnType<OpenGraphStore> {
  const { createDatabaseOwner } = await import('../adapters/database-owner.js');
  return await createDatabaseOwner({ store, connectOnly: true });
}

async function parseProductCommand(
  args: readonly string[], specs = Object.entries(COMMANDS), openGraphStore = openPublishedGraphStore,
): Promise<Parsed | number> {
  const given = args.slice(1);
  const native = usesNativeCommands(args);
  const program = new Command('madarch').enablePositionalOptions().helpCommand(false).helpOption(native)
    .showSuggestionAfterError(false).configureOutput({
      outputError: (message, write) => { if (native) write(`${import.meta.path}:452: ${message}`); },
    }).exitOverride();
  const input = productCommandWords(native ? [] : given);
  let parsed: Parsed | undefined;
  let exit = 0;
  for (const [name, spec] of specs) {
    if (native && name !== args[0]) continue;
    configureProductCommand(program, name, spec, given, input, value => { parsed = value; }, native
      ? { openGraphStore, acceptExit: code => { exit = code; } } : undefined);
  }
  try {
    await program.parseAsync(native ? [...args] : [args[0]!, ...input.words], { from: 'user' });
  } catch (error) {
    if (error instanceof CliRefusal) return printRefusal(error.message, error.withHelp);
    if (native) {
      if (error instanceof CommanderError) return error.code === 'madarch.fill-run' || error.exitCode === 0 ? error.exitCode : 2;
      console.error(`${import.meta.path}:468: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (error instanceof CommanderError) throw new Error(`Unexpected Commander diagnostic: ${error.message}`, { cause: error });
    throw error;
  }
  if (native) return exit;
  if (parsed === undefined) throw new Error('The product command did not dispatch');
  return parsed;
}

/** The list of the products home, printed one product at a time; 0 listed, 2 when the home cannot be used. */
function list(home: string | undefined, json = false): number {
  const listed: ProductList = listProducts(home === undefined ? {} : { home });
  if (listed.outcome === 'refused') {
    console.error(listed.message);
    return 2;
  }
  if (json) console.log(JSON.stringify({ products: listed.products.map(({ folder, id, name }) => ({ folder, id, name })) }));
  else if (listed.products.length === 0) console.log(`No products found in the products home. Start one with: madarch init`);
  else {
    // The hint is a command a person copies: it keeps the home this listing was read from, so the server it opens is
    // the one that holds these products (madarch start's own default home is the account's).
    const opens = home === undefined ? 'madarch start' : `madarch start --home ${shellWord(displayPath(resolve(home)))}`;
    console.log('Products:');
    for (const product of listed.products) console.log(`  • ${product.name} (${product.id}) — ${displayPath(product.folder)} (open with: ${opens})`);
  }
  for (const unreadable of listed.unreadable) console.error(`${unreadable.file}:${unreadable.line}: ${unreadable.message}`);
  return 0;
}

/** Prints one wrapper outcome the way every subcommand prints: facts whole on stdout, errors whole on stderr. */
function report(outcome: LifecycleOutcome, _json = false): number {
  for (const fact of outcome.prints) console.log(fact);
  for (const error of outcome.errors) console.error(error);
  return outcome.exit;
}

/**
 * One `repo` line: the verb must be `add`, and the name and url words must
 * be there; anything else is refused naming what the subcommand takes.
 */
function repoVerb(words: readonly string[]): { ok: true } | { ok: false; exit: number } {
  const verb = words[0];
  if (verb === undefined || verb !== 'add') {
    console.error(`the subcommand is "repo add": the verb is add, and this said ${JSON.stringify(verb ?? '')}`);
    console.error('run madarch --help for help');
    return { ok: false, exit: 2 };
  }
  return { ok: true };
}

/** The clone of one line: its url word and home, or its refusal. */
async function runClone(parsed: Parsed): Promise<number> {
  const { cloneLife } = await import('./lifecycle.js');
  return report(cloneLife({ url: parsed.words[0], home: parsed.home, env: process.env }), parsed.json);
}

/** The command's one run: parse, then the subcommand's work. The exit code
 * is 0 done, 2 when an argument, a product folder, a manifest, a port
 * already in use or an app build cannot be used (each naming what is wrong,
 * on standard error, one message), 1 when a step of the work failed. The
 * wiki's address goes to standard output; serving keeps the process alive.
 */
export interface CliDeps {
  openGraphStore?: OpenGraphStore;
  /** The app folder and build the serving is pointed at, over the process's environment. */
  app?: { appFolder?: string; buildCommand?: string; env?: Readonly<Record<string, string | undefined>> };
  /** The upgrade's injected pieces: the releases API and its fetch, the yes, the replace target. */
  upgrade?: UpgradeOptions;
  /** The opener the serving uses, over the machine's own. */
  opener?: Opener;
  /** The interactive choice for an explicitly selected local checkout. */
  chooseRepoMode?: (source: string) => Promise<RepoConnectMode>;
}

export function repoModeFromAnswer(answer: string): RepoConnectMode | undefined {
  const choice = answer.trim().toLowerCase();
  if (choice === '' || choice === 'link') return 'link';
  if (choice === 'move' || choice === 'clone') return choice;
  return undefined;
}

/** A terminal chooses a starter; scripts without an explicit choice leave the manifest to the wiki. */
async function templateChoice(parsed: Parsed, language: CommandLanguage = commandLanguage()): Promise<string> {
  if (parsed.template !== undefined) return parsed.template;
  if (process.stdin.isTTY && process.stdout.isTTY) return await askTemplate(language);
  return 'none';
}

/** The template menu of a terminal: every declared template, in their declared order, and the first one by default. */
async function askTemplate(language: CommandLanguage = commandLanguage()): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const words = initWords(language);
  try {
    console.log(words.askTemplate);
    for (const line of templateMenuLines(STARTER_TEMPLATES, language)) console.log(line);
    while (true) {
      const answer = (await prompt.question(words.chooseTemplate)).trim();
      if (answer === '') return STARTER_TEMPLATES[0]!.id;
      const index = Number(answer);
      if (Number.isInteger(index) && index >= 1 && index <= STARTER_TEMPLATES.length) return STARTER_TEMPLATES[index - 1]!.id;
      console.error(`choose a number from 1 to ${STARTER_TEMPLATES.length}`);
    }
  } finally {
    prompt.close();
  }
}

/** What the product was made from, in the words the newcomer bar uses: the template, its kinds, and where the guide is. */
function printTemplate(templateId: string, kinds: number, language: CommandLanguage = commandLanguage()): void {
  const template = starterTemplateOf(templateId);
  if (template === undefined) return;
  const words = initWords(language);
  const title = template.title[language] ?? template.title.en;
  console.log(kinds === 0 ? words.templateEmpty(MANIFESTS_GUIDE) : words.template(title, kinds, MANIFESTS_GUIDE));
}

async function askRepoMode(): Promise<RepoConnectMode> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const answer = await prompt.question('Connect this checkout by link, move or clone? [link/move/clone] (link): ');
      const choice = repoModeFromAnswer(answer);
      if (choice !== undefined) return choice;
      console.error('choose link, move or clone');
    }
  } finally {
    prompt.close();
  }
}

export async function main(args: readonly string[], deps: CliDeps = {}): Promise<number> {
  if (usesNativeCommands(args)) {
    const result = await parseProductCommand(args, undefined, deps.openGraphStore);
    if (typeof result === 'number') return result;
    throw new Error(`${import.meta.path}:604: the command group did not dispatch`);
  }
  if (args[0] === 'entity') {
    const { entityCommand } = await import('./entity-cli.js');
    return await entityCommand(args.slice(1));
  }
  if (args[0] === 'work') {
    const { workCommand } = await import('./work-cli.js');
    return await workCommand(args.slice(1), {
      readExport: file => withSpan('fs.read', { 'file.path': file }, async span => {
        const bytes = await readFile(file);
        span.setAttribute('file.bytes', bytes.length);
        return bytes;
      }),
    });
  }
  // `madarch plugin check|run` (decision 0035, item 8) is a command group of its own, parsed by its module: the
  // conformance kit and the local runner are the host's production callers, and neither takes a product.
  if (args[0] === 'plugin') {
    const { pluginCommand } = await import('../plugin/cli.js');
    return await pluginCommand(args.slice(1));
  }
  // The role of this process (madarch-8bdc.9): `--role fill` runs the fill role and nothing else, and `--role api` is the
  // api role alone — the server that answers pages and presses, which reads the store and never fills it. The word is
  // read by the one reader the entry labels the start-up with too (`./role-word.ts`), so a role can never be labelled
  // here and taken for another word there.
  const invocation = roleWordOf(args);
  if (invocation !== undefined) {
    const { role, rest } = invocation;
    if (role === 'fill') { process.env.MADARCH_ROLE = 'fill'; return await fillRoleCommand(rest); }
    if (role === 'api') {
      // The api role is every command as it stands, with this process's own role named in the environment: the server
      // reads it and starts no fill process of its own.
      process.env.MADARCH_ROLE = 'api';
      const parent = Number(process.env.MADARCH_API_PARENT ?? '0');
      const watching = parent > 1 ? setInterval(() => {
        // Reparenting detects a dead launcher even while its unreaped PID still answers signal 0.
        if (process.ppid !== parent) { process.kill(process.pid, 'SIGTERM'); return; }
        try { process.kill(parent, 0); } catch { process.kill(process.pid, 'SIGTERM'); }
      }, 50) : undefined;
      watching?.unref();
      try {
        const code = await main(rest, deps);
        // A successful serve returns while its HTTP server still runs: its parent watch lives with the process.
        if (code !== 0 && watching !== undefined) clearInterval(watching);
        return code;
      } catch (error) {
        if (watching !== undefined) clearInterval(watching);
        throw error;
      }
    }
    console.error(`unknown role "${role ?? ''}": the roles are "api" (serves the pages and the press) and "fill" (runs the fills the press asks for)`);
    return 2;
  }
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) return versionCommand();
  if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
    console.log(args.length === 0 ? `${await whereHelp()}\n\n${SHORT_HELP}` : SHORT_HELP);
    return 0;
  }
  const command = args[0]!;
  if (command === 'repo' && args[1] === 'add' && (args[2] === '--help' || args[2] === '-h') && args.length === 3) {
    console.log(commandHelp('repo'));
    return 0;
  }
  if ((args[1] === '--help' || args[1] === '-h') && args.length === 2 && command in COMMANDS) {
    console.log(commandHelp(command));
    return 0;
  }
  if (command.startsWith('--')) {
    console.error(`unknown option "${command}" before the subcommand: the subcommands are "init", "start", "stop", "status", "list", "rename", "remote", "repo add", "bootstrap", "clone", "fill", "trace", "plugin", "version" and "upgrade"`);
    console.error('run madarch --help for help');
    return 2;
  }
  if (!(command in COMMANDS)) {
    console.error(`unknown subcommand "${command}": the subcommands are "init", "start", "stop", "status", "list", "rename", "remote", "repo add", "bootstrap", "clone", "fill", "trace", "plugin", "version" and "upgrade"`);
    console.error('run madarch --help for help');
    return 2;
  }

  const spec = COMMANDS[command]!;
  if (args.slice(1).includes('--json') && !spec.flags.json) {
    console.error(`unknown option "--json" for ${command}: machine-readable output is not supported by this command`);
    console.error('run madarch --help for help');
    return 2;
  }
  const parsed = await parseProductCommand(args);
  if (typeof parsed === 'number') return parsed;
  if (['daemon-serve', 'fill'].includes(args[0] ?? '') && !parsed.probe && !args.includes('--role') && process.env.MADARCH_ROLE !== 'api' && process.env.MADARCH_ROLE !== 'fill' && process.env.MADARCH_STORE_OWNER_URL === undefined) {
    const fillHome = productHomeOf(parsed.home);
    if (command === 'fill' && daemonIsRunning({ home: fillHome })) {
      return await withDaemonStorePreparation(fillHome, async () => await main(args, deps));
    }
    return await withStorePreparationOwner(async () => {
      if (command === 'daemon-serve') {
        const home = fillHome;
        // The daemon API validates every product before binding, and it prepares the stores of the products it serves:
        // the launcher repeats neither in the preparation service process.
        // The launcher must leave the scope root before it spawns the API role.
        const layout: NodeJS.ProcessEnv = { ...process.env };
        const { prepareSandboxCgroupForChild, CGROUP_ANSWER } = await import('../plugin/sandbox-delegation.js');
        const cgroup = await prepareSandboxCgroupForChild(layout);
        const unpublish = publishStoreOwner(home);
        const { command, args: childArgs } = selfCommand(['--role', 'api', ...args]);
        // The role's environment is this one as it stands now — the store owner's address and token are set since the
        // layout was made — with the layout the launcher made for it.
        const roleEnv = startupChildEnv({
          ...process.env,
          MADARCH_API_PARENT: String(process.pid),
          ...(layout['MADARCH_PLUGIN_CGROUP'] === undefined ? {} : { MADARCH_PLUGIN_CGROUP: layout['MADARCH_PLUGIN_CGROUP'] }),
          ...(cgroup === undefined ? {} : { [CGROUP_ANSWER]: cgroup }),
        });
        const child = withStartupRole('launcher', () => {
          const terminal = startupBegin('role.launcher');
          try { const child = withSpanSync('process.run', { 'process.command': command, 'process.args': childArgs }, () => Bun.spawn([command, ...childArgs], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit', env: roleEnv })); terminal('ok'); return child; }
          catch (error) { terminal('error'); throw error; }
        });
        // A role that will not leave — one inside a store's start, say — is killed rather than waited for: the child's
        // output is this process's own, so a descendant of it holding that open would keep a stop from ever ending.
        const stop = (): void => {
          // One SIGTERM, sent by the bound itself: a second one would find the role's own handler already spent and
          // end it mid-shutdown, before it has given its stores up.
          void stopChildWithin({ pid: child.pid, kill: (signal) => { try { child.kill(signal as NodeJS.Signals); } catch { /* gone */ } }, exited: child.exited }, { what: 'the api role' })
            .then((outcome) => { if (outcome === 'stuck') process.exitCode = 1; });
        };
        process.once('SIGTERM', stop); process.once('SIGINT', stop);
        try { return await child.exited; }
        finally { process.off('SIGTERM', stop); process.off('SIGINT', stop); unpublish?.(); }
      }
      return await main(args, deps);
    });
  }
  const { home, port } = parsed;

  if (command === 'list') return list(home, parsed.json);
  if (command === 'start') return await startDaemon({ home, port, host: parsed.host });
  if (command === 'stop') return stopDaemon({ home });
  if (command === 'status') return daemonStatus({ home });
  if (command === 'daemon-serve') return await serveDaemon({ home, port: port ?? 4180, host: parsed.host });
/** The fill role: this process takes the fills pressed for the products of the home and runs them (madarch-8bdc.9). */
async function fillRoleCommand(rest: readonly string[]): Promise<number> {
  const { createDatabaseOwner } = await import('../adapters/database-owner.js');
  // Only `--home`: the fill role reads no product, serves no port and opens no page — it takes the jobs a server asked for.
  const roleCommand = 'internal-fill-role';
  const parsed = await parseProductCommand([roleCommand, ...rest], [[roleCommand, {
    positionals: [], flags: { home: true, product: false, port: false, open: false, branch: false, yes: false, json: true },
  }]]);
  if (typeof parsed === 'number') return parsed;
  const { runFillRole } = await import('../knowledge/fill-role.js');
  // The fill role watches the products home a server serves; `--home` names another one, as every other command does, and
  // the server that started it names the knowledge root it serves (a test run keeps it outside the home).
  const home = productHomeOf(parsed.home);
  const root = process.env['MADARCH_KNOWLEDGE_ROOT']?.trim();
  // The fill role watches the API that started it. A live agent claim can finish after that API exits.
  const parent = Number(process.env['MADARCH_FILL_PARENT'] ?? '0');
  return await runFillRole({
    knowledgeRoot: root === undefined || root === '' ? knowledgeRootOf(home) : root,
    ...(Number.isInteger(parent) && parent > 1 ? { parentPid: parent } : {}),
    // The settings of the home this role serves: `madarch init --home <products home>` writes its isolation answer beside
    // that home (`dirname(home)/settings.json`), so the role must read the settings from there and not from the account's
    // own madarch home, which a `--home` run never touches (ALX-3285).
    env: { ...process.env, MADARCH_HOME: dirname(home) },
    // The process that owns the binary opens the stores it works: the role itself holds no connection (decision 0033, 3).
    openStore: async (databaseFolder) => await createDatabaseOwner({ store: databaseFolder, connectOnly: true }),
  });
}

/** The products home this process serves: `--home`, else `MADARCH_HOME`, else the account's own. */
function productHomeOf(named: string | undefined): string {
  return named !== undefined && named !== '' ? resolve(named) : productsHome(process.env);
}

  if (command === 'fill') return await fillCommand(parsed, home);
  if (command === 'trace') return traceCommand(parsed, home);
  if (command === 'init') {
    const { initLife } = await import('./lifecycle.js');
    const language = await initLanguage(parsed);
    const cwd = resolve(parsed.words[0] ?? process.cwd());
    try { await withSpan('fs.mkdir', { 'file.path': cwd }, async () => await mkdir(cwd, { recursive: true })); }
    catch (error) { console.error(`cannot initialize ${cwd}: ${error instanceof Error ? error.message : String(error)}`); return 2; }
    const template = await templateChoice(parsed, language);
    await isolationChoice(parsed, language, productHomeOf(home));
    const result = initLife({ cwd, home, template, language });
    if (result.exit !== 0) return report(result);
    const folder = result.prints.find((line) => line.startsWith('folder: '))!.slice('folder: '.length);
    const source = result.prints.find((line) => line.startsWith('source: '))?.slice('source: '.length);
    const facts = Object.fromEntries(result.prints.map((line) => { const at = line.indexOf(': '); return at < 0 ? [line, true] : [line.slice(0, at), line.slice(at + 2)]; }));
    if (!parsed.json) {
      const words = initWords(language);
      console.log(words.created(basename(folder), displayPath(folder)));
      if (facts['template'] !== undefined) printTemplate(String(facts['template']), Number(facts['kinds'] ?? 0), language);
      if (source !== undefined) console.log(words.connected(displayPath(source)));
      else if (result.prints.some((line) => line.startsWith('already linked to product: '))) console.log(words.connected(displayPath(cwd)));
    }
    return await serveShared(parsed, deps, folder, true, parsed.json ? { folder, ...facts } : undefined, language);
  }
  if (command === 'reset') return await resetCommand(parsed.words[0], home, parsed.yes);
  if (command === 'version') return versionCommand();
  if (command === 'upgrade') {
    const result = await upgrade({ ...(deps.upgrade ?? {}), skipPrompt: parsed.yes });
    for (const fact of result.prints) console.log(fact);
    for (const error of result.errors) console.error(error);
    return result.exit;
  }
  if (command === 'repo') {
    const verb = repoVerb(parsed.words);
    if (!verb.ok) return verb.exit;
    const { repoAddSource } = await import('./lifecycle.js');
    const source = repoAddSource({ source: parsed.source, folder: parsed.product, cwd: process.cwd() });
    let mode = parsed.mode;
    if (source !== undefined && mode === undefined) {
      if (deps.chooseRepoMode !== undefined) mode = await deps.chooseRepoMode(source);
      else if (process.stdin.isTTY && process.stdout.isTTY) mode = await askRepoMode();
    }
    return report(await lifecycleRepo(parsed, mode, source), parsed.json);
  }
  if (command === 'catalogue') {
    const verb = parsed.words[0];
    if (verb !== 'update') {
      console.error(`usage: madarch catalogue update [--product <folder>]\n\n  update  Write the starter rules the product's manifest does not declare`);
      return 2;
    }
    const { catalogueUpdateCommand } = await import('./lifecycle.js');
    return report(catalogueUpdateCommand({ folder: parsed.product, cwd: process.cwd() }), parsed.json);
  }
  if (command === 'clone') return runClone(parsed);

  // The remaining lifecycle subcommands do not serve: their own outcomes decide.
  return report(await runWrapper(command, parsed), parsed.json);
}

/**
 * `madarch trace`: one run's timing from its trace and agent usage from its graph.
 * `--run` names the run, `--store` the store
 * whose traces are read; without either the current folder's product store is
 * read, which is the one store its fill writes.
 */
async function traceCommand(parsed: Parsed, home: string | undefined): Promise<number> {
  const resolvedHome = resolve(productsHome(process.env as DraftEnv, home));
  let store: string;
  if (parsed.store !== undefined) {
    store = resolve(parsed.store);
  } else {
    try {
      store = productStoreFolder(process.cwd(), knowledgeRootOf(resolvedHome));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  try {
    if (parsed.slow !== undefined) {
      // `--slow [ms]`: the requests over the threshold, with the stage that took the time.
      const asked = parsed.slow === true || parsed.slow === '' ? 1_000 : Number(parsed.slow);
      const overMs = Number.isFinite(asked) && asked >= 0 ? asked : 1_000;
      const slow = readSlowRequests({ store, ...(parsed.run === undefined ? {} : { runId: parsed.run }), overMs });
      if (slow.length === 0) console.log(`No request in the trace took ${String(overMs)} ms or more.`);
      for (const request of slow) {
        console.log(`${String(request.ms)} ms  ${request.method} ${request.path}  ${String(request.status)}`);
        for (const stage of request.stages) console.log(`  ${String(stage.ms).padStart(9)} ms  ${stage.name}`);
      }
      return 0;
    }
    const options = { store, ...(parsed.run === undefined ? {} : { runId: parsed.run }) };
    const report = readTraceReport(options);
    // The run's agent usage is its graph's (madarch-stm0.15 S3): the trace holds the time, the store holds the tokens.
    const database = storeDatabasePath(store);
    if (!existsSync(database)) {
      process.stdout.write(renderTraceReport(report));
    } else {
      const { createDatabaseOwner } = await import('../adapters/database-owner.js');
      const { readRunObservedUsage } = await import('../adapters/agent-usage.js');
      const { usageReportOf } = await import('../knowledge/fill-runs.js');
      const owner = await createDatabaseOwner({ store: database, connectOnly: true });
      try {
        const usage = usageReportOf(await readRunObservedUsage(owner, parsed.run ?? report.runId));
        process.stdout.write(renderTraceReport(report, usage));
      } finally {
        await owner.close();
      }
    }
    // The fill's own stages, from the same file: a detailed diagnostic says where the run got to as well as where its
    // time went (ALX-2182). The status poll no longer reads this file; this command is the explicit request for it. The
    // file is the one the report named, not a second choice of the newest trace (ALX-2211): a run that starts writing
    // between the two reads would otherwise print one run's time beside another's progress.
    const progress = readFillProgress(report.file);
    if (progress.planned > 0 || progress.published > 0 || progress.failed > 0 || progress.blocked > 0) process.stdout.write(renderFillProgress(progress));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Where the run got to, per stage, as the trace states it: the fill's own units, never a second count (ALX-2182). */
function renderFillProgress(progress: FillProgress): string {
  const held = (counts: { published: number; failed: number; blocked: number }, planned: number): string =>
    `${String(counts.published)}/${String(planned)} published${counts.failed > 0 ? `, ${String(counts.failed)} failed` : ''}${counts.blocked > 0 ? `, ${String(counts.blocked)} blocked` : ''}`;
  const lines = [`Progress: ${held(progress, progress.planned)}`];
  for (const [stage, counts] of Object.entries(progress.stages)) lines.push(`  ${stage}: ${held(counts, counts.planned)}`);
  if (progress.last !== null) lines.push(`  last: ${progress.last}`);
  return `${lines.join('\n')}\n`;
}

/**
 * `madarch fill`: start or resume the local fill, or report which agents speak
 * ACP on this machine (`--probe-acp`, decision 0026: the fill drives agents
 * over the Agent Client Protocol). The probe sends no prompt and installs
 * nothing: it stops at the initialize handshake, and names what a missing
 * adapter would be installed with.
 */
/**
 * `madarch fill`: one product's knowledge store, filled by the one orchestrator (decision 0033, item 1). It is the
 * same fill the wiki's button starts — the static stages the product's `madarch/workflows.yaml` names, over the store
 * the wiki reads (`<home>/.madarch/knowledge/<product id>`) — and it writes no page: a page is an agent's work and a
 * later stage's. `--probe-acp` reports the agents this machine speaks to, and fills nothing.
 */
async function fillCommand(parsed: Parsed, home: string | undefined): Promise<number> {
  const { startKnowledgeFill } = await import('../knowledge/fill-run.js');
  const { createDatabaseOwner } = await import('../adapters/database-owner.js');
  const probe = parsed.probe;
  const json = parsed.json === true;
  // A probe reports what this machine can connect and fills nothing: an agent named beside it has nothing to drive.
  if (probe && (parsed.agent !== undefined || parsed.tokenCap !== undefined)) {
    console.error('--probe-acp reports the agents on this machine and fills nothing: drop --agent and --token-cap');
    return 2;
  }
  if (probe) {
    try {
      // The ACP client and its protocol library are loaded only here: every other command starts without them.
      const acp = await import('../fill/acp-probe.js');
      const report = await acp.probeAcpAgents({ cwd: process.cwd() });
      console.log(json ? JSON.stringify(report) : acp.formatAcpProbe(report));
      return 0;
    } catch (error) { console.error((error as Error).message); return 1; }
  }
  const folder = resolve(parsed.product ?? process.cwd());
  const identity = readProduct(folder);
  if (!identity.ok) { console.error(`${identity.file}:${identity.line}: ${identity.message}`); return 1; }
  const resolvedHome = resolve(productsHome(process.env as DraftEnv, home));
  const storeFolder = productStoreFolder(folder, knowledgeRootOf(resolvedHome));
  const runId = `fill-${new Date().toISOString().replace(/[-:.]/gu, '').replace(/Z$/u, 'Z')}`;
  // A selective fill (madarch-stm0.6, decision 0035 items 11 and 31): the entities the person named, the kinds they need
  // and the kinds that need them, in the dependency order the manifest declares. The command names what the request
  // added before the run starts, so a press that fills more than it was asked for says so.
  const { readKinds } = await import('./manifest/kinds.js');
  const { readFillTargets } = await import('../knowledge/fill-targets.js');
  const { readPinnedGraphContract, readPinnedPluginInstallations } = await import('./preparation-contract.js');
  let targets: { kinds: readonly string[]; vertex?: string; requested?: readonly string[] } | undefined;
  if (parsed.entities !== undefined || parsed.vertex !== undefined) {
    const kinds = readKinds(folder);
    if (!kinds.present) { console.error(`${kinds.file}:1: the product ${displayPath(folder)} has no manifest, so it declares no entity to fill: madarch init --template everything writes one`); return 1; }
    const read = readFillTargets(kinds.manifest, { ...(parsed.entities === undefined ? {} : { entities: parsed.entities }), ...(parsed.vertex === undefined ? {} : { vertex: parsed.vertex }) });
    if (!read.ok) { console.error(read.message); return 1; }
    for (const entry of read.targets.entries) {
      if (entry.reason === 'dependency') console.log(`Also filling ${entry.kind}, needed by ${entry.namedBy}.`);
    }
    console.log(read.targets.vertex === undefined
      ? `Filling in dependency order: ${read.targets.order.join(', ')}.`
      : `Rewriting only ${read.targets.vertex}, and nothing else.`);
    targets = { kinds: read.targets.order, requested: read.targets.entries.filter((entry) => entry.reason === 'requested').map((entry) => entry.kind), ...(read.targets.vertex === undefined ? {} : { vertex: read.targets.vertex }) };
  }
  // An agent fill needs no cap (owner's decision, 2026-11-30): the run works until it has an answer. `--token-cap` is
  // the explicit hard bound a smoke run takes, and the run's plan refuses nothing for its absence.
  let run;
  try {
    await requestStorePreparation(storeDatabasePath(storeFolder), await readPinnedGraphContract(folder), await readPinnedPluginInstallations(folder));
    const { pluginAgentOptions } = await import('../knowledge/agents.js');
    const pluginAgent = parsed.agent === undefined ? undefined : pluginAgentOptions(parsed.agent, process.env as DraftEnv, join(storeFolder, 'agent-runs'));
    run = await startKnowledgeFill({ ...(pluginAgent === undefined ? {} : { pluginAgent }), ...(parsed.tokenCap === undefined ? {} : { tokenCap: parsed.tokenCap }), ...(parsed.maxUnits === undefined ? {} : { maxUnits: parsed.maxUnits }), ...(parsed.retries === undefined ? {} : { retries: parsed.retries }), productFolder: folder, storeFolder, runId, prepareContract: async (contract) => await requestStorePreparation(storeDatabasePath(storeFolder), contract, await readPinnedPluginInstallations(folder)), database: await createDatabaseOwner({ store: storeDatabasePath(storeFolder), connectOnly: true }), ...(targets === undefined ? {} : { targets }), ...(parsed.workers === undefined ? {} : { workers: parsed.workers }) });
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  const result = await run.done;
  if (json) {
    console.log(JSON.stringify({ product: { name: identity.product.name, folder }, runId, ...result }));
    return result.ok ? 0 : 1;
  }
  // A press the product refused never started a run: saying "failed" there would read as a broken product, and the words
  // after it say what is true (madarch-8bdc.2.18).
  console.log(`Fill ${runId}: ${result.ok ? result.state : result.refused === true ? 'not started' : 'failed'}`);
  console.log(`Product: ${identity.product.name} in ${displayPath(folder)}`);
  console.log(`Store: ${displayPath(storeFolder)}`);
  console.log(`Units: ${String(result.units)}`);
  if (!result.ok) { if (result.message !== undefined) console.error(result.message); return 1; }
  console.log('Watch the pages with: madarch start');
  return 0;
}


function displayPath(folder: string): string {
  const home = process.env.HOME;
  return home && folder.startsWith(`${home}/`) ? `~/${folder.slice(home.length + 1)}` : folder;
}

/**
 * The language a first run asks for (madarch-64o5.84): a terminal, no `--json`, no `MADARCH_LANG` and no language this
 * machine remembers. The answer is kept in the madarch home's `settings.json` — where the wiki's reading role lives —
 * so every later command and the wiki speak it; a person who answers nothing keeps the default from the locale.
 */
async function initLanguage(parsed: Parsed): Promise<CommandLanguage> {
  if (parsed.json === true || process.env['MADARCH_LANG'] !== undefined) return commandLanguage();
  if (!(process.stdin.isTTY && process.stdout.isTTY)) return commandLanguage();
  if (rememberedLanguage() !== undefined) return commandLanguage();
  const asked = await askLanguage();
  try {
    const { writeLanguage } = await import('../knowledge/settings.js');
    writeLanguage(process.env, asked);
  } catch (error) {
    console.error(`the language could not be remembered: ${(error as Error).message}`);
  }
  return asked;
}

/** The question a first run asks, as one string, so a test reads it exactly. */
export function languageQuestion(fallback: CommandLanguage): string {
  return `Language / Язык: 1. Русский 2. English (${fallback === 'ru' ? '1' : '2'}): `;
}

/** What one answer names: a number or a language's own word, and the default when it names neither. */
export function languageFromAnswer(answer: string, fallback: CommandLanguage): CommandLanguage {
  const said = answer.trim().toLowerCase();
  if (said === '') return fallback;
  if (said === '1' || said.startsWith('ru') || said.startsWith('рус')) return 'ru';
  if (said === '2' || said.startsWith('en') || said.startsWith('англ')) return 'en';
  return fallback;
}

/** The language menu of a terminal: Russian first, English second, and the machine's own language by default. */
async function askLanguage(): Promise<CommandLanguage> {
  const fallback = commandLanguage();
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return languageFromAnswer(await prompt.question(languageQuestion(fallback)), fallback);
  } finally {
    prompt.close();
  }
}

/**
 * The isolation answer this machine remembers, asked once in a terminal when the sandbox cannot work here. The answer
 * belongs to the products home this run serves, so `--home` places it beside that home rather than in the account's own
 * settings (madarch-64o5.86).
 */
async function isolationChoice(parsed: Parsed, language: CommandLanguage, home: string): Promise<void> {
  if (parsed.json === true || !(process.stdin.isTTY && process.stdout.isTTY)) return;
  const { readPluginsUnconfined, writePluginsUnconfined } = await import('../knowledge/settings.js');
  // The settings file of a products home stands in the madarch home that holds it.
  const env = { ...process.env, MADARCH_HOME: dirname(home) };
  if (readPluginsUnconfined(env) !== undefined) return;
  const { probePluginSandbox } = await import('../plugin/sandbox-probe.js');
  const probe = await probePluginSandbox({ env });
  if (probe.state === 'confined') return;
  const words = initWords(language);
  console.log(words.isolationQuestion(probe.reason));
  const answer = await askIsolation(language);
  try { writePluginsUnconfined(env, answer); }
  catch (error) { console.error(`the isolation answer could not be remembered: ${(error as Error).message}`); }
}

/** What one answer names: yes is 1 or a word for it, everything else is no. */
export function isolationFromAnswer(answer: string): boolean {
  const said = answer.trim().toLowerCase();
  return said === '1' || said.startsWith('y') || said.startsWith('д') || said.startsWith('да');
}

/** The one question a terminal asks about isolation; no means do not fill, and is the default. */
async function askIsolation(language: CommandLanguage): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return isolationFromAnswer(await prompt.question(initWords(language).isolationChoice));
  } finally {
    prompt.close();
  }
}

/** Every line `init` prints, in the language the person chose. */
function initWords(language: CommandLanguage): {
  created: (name: string, where: string) => string;
  connected: (where: string) => string;
  template: (title: string, kinds: number, guide: string) => string;
  templateEmpty: (guide: string) => string;
  running: (url: string) => string;
  alreadyRunning: (url: string) => string;
  sshLead: string;
  sshOpen: (port: number, name: string) => string;
  browserFailed: (why: string) => string;
  askTemplate: string;
  chooseTemplate: string;
  isolationQuestion: (reason: string) => string;
  isolationChoice: string;
} {
  if (language === 'ru') {
    return {
      created: (name, where) => `✓ Продукт «${name}» создан в ${where}`,
      connected: (where) => `✓ Ваш репозиторий подключён: ${where} (он остаётся на месте)`,
      template: (title, kinds, guide) => `✓ Шаблон «${title}»: видов в madarch/kinds/ — ${String(kinds)}; шаблоны страниц и плагины этих видов — рядом (${guide})`,
      templateEmpty: (guide) => `✓ Шаблон: набор не скопирован; напишите madarch/catalog.yaml и madarch/kinds/<group>/<subgroup>/<kind>.yaml, чтобы задать виды вики (${guide})`,
      running: (url) => `Wiki работает по адресу ${url}`,
      alreadyRunning: (url) => `Wiki уже работает по адресу ${url}`,
      sshLead: 'Эта машина удалённая (SSH). Чтобы открыть вики у себя, выполните там:',
      sshOpen: (port, name) => `и откройте http://localhost:${String(port)}/products/${name}/`,
      browserFailed: (why) => `Браузер не открылся: ${why}`,
      askTemplate: 'С какого шаблона начать продукт?',
      chooseTemplate: `Выберите 1-${String(STARTER_TEMPLATES.length)} (1): `,
      isolationQuestion: (reason) => `На этой машине плагины нельзя изолировать: ${reason}. Запускать их без изоляции (они смогут читать и писать то же, что и вы)?`,
      isolationChoice: '1. Да 2. Нет (2): ',
    };
  }
  return {
    created: (name, where) => `✓ Created the product "${name}" in ${where}`,
    connected: (where) => `✓ Connected your repository ${where} (it stays where it is)`,
    template: (title, kinds, guide) => `✓ Template "${title}": ${String(kinds)} kinds in madarch/kinds/, with the page templates and plugins those kinds use (${guide})`,
    templateEmpty: (guide) => `✓ Template: no manifest was copied; write madarch/catalog.yaml and madarch/kinds/<group>/<subgroup>/<kind>.yaml to give the wiki its kinds (${guide})`,
    running: (url) => `The wiki is running at ${url}`,
    alreadyRunning: (url) => `The wiki is already running at ${url}`,
    sshLead: 'This machine is remote (SSH). To open the wiki on your computer, run there:',
    sshOpen: (port, name) => `and open http://localhost:${String(port)}/products/${name}/`,
    browserFailed: (why) => `The browser was not opened: ${why}`,
    askTemplate: 'Which template should the product start from?',
    chooseTemplate: `Choose 1-${String(STARTER_TEMPLATES.length)} (1): `,
    isolationQuestion: (reason) => `Plugins cannot be isolated on this machine: ${reason}. Run them without isolation (they can read and write what you can)?`,
    isolationChoice: '1. Yes 2. No (2): ',
  };
}

/**
 * The next steps one reader follows after the product's wiki is up, in the person's language. Every button and page
 * name the steps quote is the wiki's own, read from its locale files (`wiki-words.ts`), so the text cannot drift from
 * the interface it describes; the steps around the names are ours.
 */
export function nextSteps(folder: string, init: boolean, language: CommandLanguage = commandLanguage()): void {
  const shown = displayPath(folder);
  const words = wikiWords(language);
  const ru = language === 'ru';
  console.log('');
  console.log(ru ? 'Далее:' : 'Next:');
  if (init) {
    if (ru) {
      console.log(`  1. Откройте адрес wiki выше. При первом входе ответьте на «${words.roleQuestion}»: wiki показывает то, что нужно выбранной роли.`);
      console.log(`  2. Нажмите «${words.fill}» и отметьте виды в «${words.catalogue}»; то, что им нужно, добавится само.`);
      console.log(`  3. На странице «${words.prepare}» выберите «${words.pluginsOnly}» (без агента и без токенов) или агента с ограничением токенов, затем «${words.start}»; за прогоном следите на его странице.`);
    } else {
      console.log(`  1. Open the wiki address above. On the first visit answer "${words.roleQuestion}": the wiki shows what the role you choose needs.`);
      console.log(`  2. Press "${words.fill}" and pick the kinds in the "${words.catalogue}"; what they need is added for you.`);
      console.log(`  3. On the "${words.prepare}" page choose "${words.pluginsOnly}" (no agent, no tokens) or an agent with a token limit, then "${words.start}"; follow the run on its own page.`);
    }
  } else if (ru) {
    console.log(`  • Wiki открывается на домашней странице продукта: «${words.fill}» ведёт в «${words.catalogue}», где отмечают виды, а «${words.prepare}» — где выбирают «${words.pluginsOnly}» или агента с ограничением токенов. Ничего не читается и не пишется, пока вы не запустите.`);
    console.log(`  • Документы продукта — файлы Markdown в ${shown}/docs/; их пишет человек или агент. Чтобы читать и код, подключите репозиторий (madarch repo add <name> <url>) до заполнения.`);
  } else {
    console.log(`  • The wiki opens on the product\'s home page: "${words.fill}" leads to the "${words.catalogue}" where the kinds are picked, and "${words.prepare}" is where "${words.pluginsOnly}" or an agent with a token limit is chosen. Nothing is read or written until you start it.`);
    console.log(`  • Product documents are Markdown files in ${shown}/docs/, written by a person or an agent. To read code too, connect a code repository (madarch repo add <name> <url>) before the fill.`);
  }
  console.log(ru ? '  • Wiki работает в фоне: адрес открывается в любое время; madarch stop останавливает её.' : '  • The wiki keeps running in the background: open the address again any time; madarch stop ends it.');
}

/**
 * The non-blocking tail of `init` (change madarch-zcti): the
 * home's shared server is started or reused, the product's address under it
 * is printed — over SSH with the tunnel command — and the command returns
 * at once where `serve` would have kept running. `jsonBase` carries the
 * facts already collected; the daemon's own are added beside them and one
 * JSON line is printed.
 */
async function serveShared(parsed: Parsed, deps: CliDeps, folder: string, init: boolean, jsonBase?: Record<string, unknown>, language: CommandLanguage = commandLanguage()): Promise<number> {
  const words = initWords(language);
  const daemonTerminal = startupBegin('ensureDaemon');
  const started = await ensureDaemon({ home: parsed.home, port: parsed.port, appFolder: deps.app?.appFolder, buildCommand: deps.app?.buildCommand, env: deps.app?.env }).catch((error: unknown) => { daemonTerminal('error'); throw error; });
  daemonTerminal(started.ok ? (started.reused ? 'reused' : 'ok') : 'error');
  if (!started.ok) { console.error(started.message); return 1; }
  const name = encodeURIComponent(basename(folder));
  const url = `${started.url}/products/${name}/`;
  const env: ServeEnv = deps.app?.env ?? process.env;
  const ssh = Boolean(env.SSH_CONNECTION || env.SSH_TTY);
  const tunnel = `ssh -L ${started.port}:127.0.0.1:${started.port} ${env.USER || '<user>'}@${(env.SSH_CONNECTION ?? '').split(/\s+/)[2] ?? '<host>'}`;
  if (jsonBase !== undefined) {
    // The same facts the human lines carry, the port note included: a
    // machine consumer is told that --port did not apply exactly as a
    // person reading the lines is.
    const address = startupBegin('address.write.json');
    try {
      console.log(JSON.stringify({
        ...jsonBase,
        url,
        pid: started.pid,
        port: started.port,
        reused: started.reused,
        ...(started.requestedPort === undefined ? {} : { requestedPort: started.requestedPort }),
        ...(started.note === undefined ? {} : { portNote: started.note }),
        ...(ssh ? { sshTunnel: tunnel } : {}),
      }));
      address('ok');
    } catch (error) { address('error'); throw error; }
    return 0;
  }
  const address = startupBegin('address.write.human');
  try {
    console.log(started.reused ? words.alreadyRunning(url) : words.running(url));
    address('ok');
  } catch (error) { address('error'); throw error; }
  if (started.note !== undefined) console.log(started.note);
  if (ssh) {
    console.log(words.sshLead);
    console.log(`  ${tunnel}`);
    console.log(words.sshOpen(started.port, name));
  }
  const noDesktop = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  const open = parsed.open !== false && !ssh && (!noDesktop || Boolean(deps.opener || env.MADARCH_BROWSER?.trim() || env.BROWSER?.trim()));
  if (open) {
    void (deps.opener ?? machineOpener(env))(url).then((opened) => { if (!opened.ok) console.error(words.browserFailed(opened.message)); });
  }
  nextSteps(folder, init, language);
  return 0;
}

/** `madarch version`: one fact the release answers with (or `dev` in a checkout); 0, always. */
function versionCommand(): number {
  console.log(`version: ${runningVersion()}`);
  return 0;
}

/** The wrapper work of the lifecycle subcommands (rename, remote, repo, bootstrap), chose by the word. */
async function runWrapper(command: string, parsed: Parsed): Promise<LifecycleOutcome> {
  const { renameLife, remoteLife, bootstrapLife } = await import('./lifecycle.js');
  if (command === 'rename') return renameLife({ name: parsed.words[0], folder: parsed.product, cwd: process.cwd() });
  if (command === 'remote') {
    return remoteLife({ url: parsed.words[0], folder: parsed.product, cwd: process.cwd() });
  }
  if (command === 'bootstrap') return bootstrapLife({ folder: parsed.product, cwd: process.cwd() });
  return lifecycleRepo(parsed);
}

/** The repo subcommand's work: the verb is decided first, whole and named. */
async function lifecycleRepo(parsed: Parsed, mode: RepoConnectMode | undefined = parsed.mode, source?: string): Promise<LifecycleOutcome> {
  const { repoAddLife } = await import('./lifecycle.js');
  const outcome = repoAddLife({
    name: parsed.words[1],
    url: parsed.words[2],
    ...(parsed.branch === undefined ? {} : { branch: parsed.branch }),
    ...(source === undefined ? {} : { source }),
    ...(mode === undefined ? {} : { mode }),
    folder: parsed.product,
    cwd: process.cwd(),
  });
  return outcome;
}

/** What a reset removes and keeps, in the words both the command and the wiki's confirmation use. */
export function describeReset(name: string, plan: ResetPlan): string[] {
  return [
    `Starting ${name} over removes:`,
    `  - the product's graph data, which the next fill builds again from the code${plan.store.length === 0 ? ' (there is none now)' : ''}`,
    ...(plan.agentPages.length === 0 ? ['  - no page: the agent has written none'] : [`  - the ${plan.agentPages.length} page${plan.agentPages.length === 1 ? '' : 's'} the agent wrote: ${plan.agentPages.join(', ')}`]),
    `  - ${plan.unansweredQuestions.length} unanswered agent question${plan.unansweredQuestions.length === 1 ? '' : 's'}${plan.unansweredQuestions.length === 0 ? '' : `: ${plan.unansweredQuestions.join(', ')}`}`,
    `${plan.keptAnswers.length} answers stay${plan.keptAnswers.length === 0 ? '' : `: ${plan.keptAnswers.join(', ')}`}. People's corrections stay too.`,
    'It keeps every other file of the product, the code repositories under repos/, and the choice of the agent.',
    ...(plan.keptPages.length === 0 ? [] : [`Pages in those places that a person wrote stay: ${plan.keptPages.join(', ')}.`]),
  ];
}

/** `madarch reset <product>`: starts the product's knowledge over, asking first unless `--yes` is given. */
async function resetCommand(name: string | undefined, homeOption: string | undefined, yes: boolean): Promise<number> {
  const root = productsHome(process.env as DraftEnv, homeOption);
  const listed = listProducts({ home: root });
  const names = listed.outcome === 'listed' ? listed.products.map((entry) => basename(entry.folder)) : [];
  if (name === undefined || !names.includes(name)) {
    console.error(`${root}:1: madarch reset <product>: ${name === undefined ? 'name the product' : `no product "${name}" in ${root}`}; the products are ${names.length === 0 ? '(none)' : names.join(', ')}`);
    return 2;
  }
  const folder = join(root, name);
  const read = readProduct(folder);
  if (!read.ok) {
    console.error(`${read.file}:${read.line}: ${read.message}`);
    return 1;
  }
  const server = daemonUrl({ home: root });
  const asServer = server === undefined ? undefined : `${server}/products/${encodeURIComponent(name)}${API.reset}`;
  const execute = async (): Promise<number> => {
    const { KnowledgeProduct } = await import('../knowledge/product.js');
    const product = asServer === undefined ? new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(root) }) : undefined;
    try {
      let plan: ResetPlan;
      if (asServer !== undefined) {
        const answer = await withSpan('net.fetch', { 'http.method': 'GET', 'http.url': asServer }, async (span) => {
          const result = await fetch(asServer);
          span.setAttribute('http.status', result.status);
          return result;
        });
        if (!answer.ok) throw new Error(`the background server at ${server} answered ${answer.status}: ${await answer.text()}`);
        plan = await answer.json() as ResetPlan;
      } else {
        plan = await product!.resetPlan();
      }
      for (const line of describeReset(name, plan)) console.log(line);
      if (!yes) {
        process.stderr.write('proceed? [y/N] ');
        const { answeredFromStdin } = await import('./upgrade.js');
        const answer = answeredFromStdin()();
        if (!/^(y|yes)$/i.test(answer.trim())) {
          console.error(`${folder}:1: nothing was removed: the answer was ${JSON.stringify(answer)}, yes is y or yes`);
          return 2;
        }
      }
      if (asServer !== undefined) {
        const done = await withSpan('net.fetch', { 'http.method': 'POST', 'http.url': asServer }, async (span) => {
          const result = await fetch(asServer, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preview: plan }) });
          span.setAttribute('http.status', result.status);
          return result;
        });
        if (!done.ok) throw new Error(`the background server at ${server} refused: ${await done.text()}`);
      } else {
        const done = await product!.reset(plan);
        if (!done.ok) throw new Error(done.message);
      }
      console.log(`Done. ${name} reads as an empty product: open its wiki and press the button to fill it again.`);
      return 0;
    } finally { await product?.close(); }
  };
  try {
    return asServer === undefined ? await withStorePreparationOwner(execute) : await execute();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(/^\/[^\n]*:\d+:/.test(message) ? message : `${folder}:1: ${message}`);
    return 1;
  }
}
