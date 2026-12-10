import { Command, CommanderError, Option } from 'commander';
import { resolve } from 'node:path';
import type { openFillRunQueue } from '../fill/run-jobs.js';
import type { GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { SharedReadTool } from '../mcp/read-arguments.js';
import { byCodePoint } from '../model/order.js';
import { productsHome } from './home.js';
import { MANIFEST_FILE, readProduct } from './manifest.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from './store.js';

interface LocationOptions {
  product?: string;
  home?: string;
  json?: boolean;
}

interface GraphData {
  kinds?: { kind: string; label: string; count: number }[];
  hits?: { ref: { uid: string }; kind: string; label: string }[];
  entities?: {
    ref: { uid: string }; identity: { kind: string }; label: string;
    textFields: { field: string; source: string; lines?: number }[];
  }[];
  text?: string;
}

interface GraphAnswer {
  data?: GraphData;
  error?: { message: string; path?: string };
  _meta?: {
    ignored_arguments?: { path: string; value: string; suggestions: readonly string[] }[];
    truncated?: boolean;
  };
}

type OpenGraphStore = (store: string) => Promise<GraphReadOwner & Parameters<typeof openFillRunQueue>[0] & { close(): Promise<void> }>;

function plainText(data: GraphData): void {
  if (data.text !== undefined) {
    process.stdout.write(data.text);
    return;
  }
  for (const item of data.kinds ?? []) console.log(`${item.kind}  ${item.label}  ${item.count}`);
  for (const item of data.hits ?? []) console.log(`${item.ref.uid}  ${item.kind}  ${item.label}`);
  for (const item of data.entities ?? []) console.log(`${item.ref.uid}  ${item.identity.kind}  ${item.label}`);
}

function printAnswer(result: { answer: unknown; isError?: boolean }, location: string, json: boolean): number {
  const answer = result.answer as GraphAnswer;
  if (result.isError && answer.error !== undefined) {
    console.error(`${location}:1: ${answer.error.message}${answer.error.path === undefined ? '' : ` (${answer.error.path})`}`);
    return 2;
  }
  const ignored = answer._meta?.ignored_arguments;
  if (ignored !== undefined && ignored.length > 0) {
    // The port reports unrecognized kinds as ignored arguments, including suggested spellings.
    for (const argument of ignored) console.error(`${location}:1: ignored_arguments ${JSON.stringify(argument)}`);
    return 2;
  }
  if (json) console.log(JSON.stringify(result.answer));
  else {
    if (answer.data !== undefined) plainText(answer.data);
    if (answer._meta?.truncated) console.error(`${location}:1: The read response is truncated. Narrow the query or line range.`);
  }
  return 0;
}

/** Read one product's published graph using the same port as the task tools. */
export async function graphCommand(args: readonly string[], openStore: OpenGraphStore): Promise<number> {
  let exit = 0;
  const graph = new Command('madarch graph').helpCommand(false).exitOverride()
    .description('Read the published product graph (replaces the MCP read tools)')
    .configureOutput({ outputError: (message, write) => write(`command line:1: ${message}`) });
  const read = async (options: LocationOptions, tool: SharedReadTool, input: Record<string, unknown>) => {
    const folder = resolve(options.product ?? process.cwd());
    const manifest = resolve(folder, MANIFEST_FILE);
    const product = readProduct(folder);
    if (!product.ok) {
      console.error(`${product.file}:${product.line}: ${product.message}`);
      return 2;
    }
    let database: string;
    try {
      database = storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(productsHome(process.env, options.home))));
    } catch (error) {
      console.error(`${manifest}:1: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    let owner: Awaited<ReturnType<OpenGraphStore>> | undefined;
    let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
    try {
      owner = await openStore(database);
      const opened = owner;
      const [{ productGraphRead }, { openFillRunQueue }, { declareFileTextQueue }] = await Promise.all([
        import('../knowledge/product-graph-read.js'), import('../fill/run-jobs.js'), import('../knowledge/file-texts.js'),
      ]);
      const port = productGraphRead({
        owner: opened,
        folder,
        product: () => product.product,
        fileTextQueue: async () => {
          queue ??= await openFillRunQueue(opened);
          await declareFileTextQueue(queue);
          return queue;
        },
      });
      if (tool === 'read_text' && input.field === undefined) {
        const found = await port('get_entities', { targets: [input.target], include: [] });
        if (found.isError) return printAnswer(found, manifest, false);
        const fields = (found.answer as GraphAnswer).data?.entities?.[0]?.textFields ?? [];
        const available = fields.filter(field => field.lines !== undefined).map(field => field.field).sort(byCodePoint);
        input = { ...input, field: fields.find(field => field.source === 'pinned')?.field ?? available[0] };
      }
      return printAnswer(await port(tool, input), manifest, options.json === true);
    } catch (error) {
      console.error(`${database}:1: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    } finally {
      try { await queue?.stop(); }
      finally { await owner?.close(); }
    }
  };
  const location = (command: Command) => command
    .option('--product <folder>', 'Product folder (defaults to the current folder)')
    .option('--home <folder>', 'Products home')
    .option('--json', 'Print the shared read response as JSON');

  location(graph.command('schema').description('List kinds or show one kind’s schema (graph_overview)'))
    .option('--kind <kind>', 'Show details for this kind')
    .action(async (options: LocationOptions & { kind?: string }) => {
      exit = await read(options, 'graph_overview', options.kind === undefined ? {} : { kinds: [options.kind] });
    });
  location(graph.command('search').description('Search for entities (search_entities)'))
    .argument('<query>', 'Search text')
    .option('--kinds <kinds>', 'Comma-separated kind names')
    .option('--limit <n>', 'Maximum hits')
    .addOption(new Option('--mode <mode>', 'General graph search (names) or file paths only (paths)').choices(['names', 'paths']))
    .action(async (query: string, options: LocationOptions & { kinds?: string; limit?: string; mode?: string }) => {
      exit = await read(options, 'search_entities', {
        query, kinds: options.kinds?.split(',').map(kind => kind.trim()),
        limit: options.limit === undefined ? undefined : Number(options.limit),
        mode: options.mode === 'names' ? 'all' : options.mode,
      });
    });
  location(graph.command('show').description('Read one entity by UID (get_entity / get_entities)'))
    .argument('<uid>', 'Entity UID')
    .option('--include <sections>', 'Comma-separated sections: fields, edges, evidence, opinions')
    .action(async (uid: string, options: LocationOptions & { include?: string }) => {
      exit = await read(options, 'get_entities', { targets: [{ uid }], include: options.include?.split(',').map(section => section.trim()) });
    });
  location(graph.command('text').description('Read text from one entity (read_text)'))
    .argument('<uid>', 'Entity UID')
    .option('--field <selector>', 'Text field (defaults to pinned source or the first populated text field)')
    .option('--line-start <n>', 'First line, inclusive')
    .option('--line-end <n>', 'Last line, inclusive')
    .action(async (uid: string, options: LocationOptions & { field?: string; lineStart?: string; lineEnd?: string }) => {
      exit = await read(options, 'read_text', {
        target: { uid }, field: options.field,
        lineStart: options.lineStart === undefined ? undefined : Number(options.lineStart),
        lineEnd: options.lineEnd === undefined ? undefined : Number(options.lineEnd),
      });
    });
  try {
    if (args.length === 0) graph.outputHelp();
    else await graph.parseAsync([...args], { from: 'user' });
    return exit;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    throw error;
  }
}
