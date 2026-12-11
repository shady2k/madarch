import { Option, type Command } from 'commander';
import { resolve } from 'node:path';
import type { openFillRunQueue } from '../fill/run-jobs.js';
import type { GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { SharedReadTool } from '../graph/read-reference-argument.js';
import { byCodePoint } from '../model/order.js';
import { withSpan } from '../obs/trace.js';
import { productsHome } from './home.js';
import { MANIFEST_FILE, readProduct } from './manifest.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from './store.js';
import { callFillRun } from './fill-cli.js';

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

export type OpenGraphStore = (store: string) => Promise<GraphReadOwner & Parameters<typeof openFillRunQueue>[0] & { close(): Promise<void> }>;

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

/** Register the same graph commands for a published product and a live fill. */
export function configureGraphCommand(graph: Command, openStore: OpenGraphStore, accept: (exit: number) => void): void {
  const scoped = Boolean(process.env.MADARCH_API_URL);
  graph.description('Read the published product graph or the graph granted to the current fill');
  graph.action(() => graph.outputHelp());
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
  const readGraphCommand = async (options: LocationOptions, tool: SharedReadTool, input: Record<string, unknown>, fromStdin: boolean) => {
    const exit = await withSpan('cli.graph.read', { 'cli.graph.command': tool }, async () => {
      if (!scoped) return await read(options, tool, input);
      const raw = fromStdin && !process.stdin.isTTY ? await Bun.stdin.text() : '';
      return await callFillRun('graph', tool, raw.trim() === '' ? JSON.stringify(input) : raw);
    });
    accept(exit);
  };
  const location = (command: Command) => command
    .option('--product <folder>', 'Product folder (defaults to the current folder)')
    .option('--home <folder>', 'Products home')
    .option('--json', 'Print the shared read response as JSON');

  location(graph.command('schema').description('List kinds or show one kind’s schema (graph_overview)'))
    .option('--kind <kind>', 'Show details for this kind')
    .action(async (options: LocationOptions & { kind?: string }) => {
      await readGraphCommand(options, 'graph_overview', options.kind === undefined ? {} : { kinds: [options.kind] }, options.kind === undefined);
    });
  location(graph.command('search').description('Search for entities (search_entities)'))
    .argument(scoped ? '[query]' : '<query>', 'Search text')
    .option('--kinds <kinds>', 'Comma-separated kind names')
    .option('--limit <n>', 'Maximum hits')
    .addOption(new Option('--mode <mode>', 'General graph search (names) or file paths only (paths)').choices(['names', 'paths']))
    .action(async (query: string | undefined, options: LocationOptions & { kinds?: string; limit?: string; mode?: string }) => {
      await readGraphCommand(options, 'search_entities', {
        query, kinds: options.kinds?.split(',').map(kind => kind.trim()),
        limit: options.limit === undefined ? undefined : Number(options.limit),
        mode: options.mode === 'names' ? 'all' : options.mode,
      }, query === undefined);
    });
  location(graph.command('show').description('Read one entity by UID (get_entity / get_entities)'))
    .argument(scoped ? '[uid]' : '<uid>', 'Entity UID')
    .option('--include <sections>', 'Comma-separated sections: fields, edges, evidence, opinions')
    .action(async (uid: string | undefined, options: LocationOptions & { include?: string }) => {
      await readGraphCommand(options, 'get_entities', { targets: [{ uid }], include: options.include?.split(',').map(section => section.trim()) }, uid === undefined);
    });
  location(graph.command('text').description('Read text from one entity (read_text)'))
    .argument(scoped ? '[uid]' : '<uid>', 'Entity UID')
    .option('--field <selector>', 'Text field (defaults to pinned source or the first populated text field)')
    .option('--line-start <n>', 'First line, inclusive')
    .option('--line-end <n>', 'Last line, inclusive')
    .action(async (uid: string | undefined, options: LocationOptions & { field?: string; lineStart?: string; lineEnd?: string }) => {
      await readGraphCommand(options, 'read_text', {
        target: { uid }, field: options.field,
        lineStart: options.lineStart === undefined ? undefined : Number(options.lineStart),
        lineEnd: options.lineEnd === undefined ? undefined : Number(options.lineEnd),
      }, uid === undefined);
    });
  if (scoped) {
    graph.command('describe').description('Show the read schemas for the current fill')
      .option('--json').action(async () => accept(await callFillRun('graph', 'describe', '{}')));
    graph.command('query').description('Read the graph through a granted GraphQL query on standard input')
      .option('--json').action(async () => accept(await callFillRun('graph', 'graph_query', await Bun.stdin.text())));
    graph.command('query-text').description('Read text through the granted GraphQL field request on standard input')
      .option('--json').action(async () => accept(await callFillRun('graph', 'graph_text', await Bun.stdin.text())));
  }
}
