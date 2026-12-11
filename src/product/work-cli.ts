/** Commander's tracker commands over the product's shared graph store. */
import { Command, CommanderError } from 'commander';
import { resolve } from 'node:path';
import { AuthoredRefusal } from '../graph/authored.js';
import { EntityIdRefusal } from '../graph/entity-id.js';
import { GraphRefusal } from '../graph/validation.js';
import { WorkQueueRefusal } from '../graph/work-queue.js';
import { KnowledgeProduct } from '../knowledge/product.js';
import { parseBeadsExport } from './beads-export.js';
import { entityProductFolder } from './entity-cli.js';
import { productsHome } from './home.js';
import { KINDS_FILE } from './manifest/kinds.js';
import { knowledgeRootOf } from './store.js';
import { withStorePreparation } from './store-preparation.js';

interface Location {
  product?: string;
  home?: string;
  json?: boolean;
}

const repeat = (value: string, previous: string[]) => [...previous, value];

async function stdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)); }
  catch { throw new AuthoredRefusal(400, 'stdin must be valid UTF-8'); }
}

function fieldsOf(entries: readonly string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = Object.create(null);
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    const name = entry.slice(0, equals);
    if (equals <= 0 || Object.hasOwn(fields, name)) throw new AuthoredRefusal(400, '--field requires a unique name=value');
    const raw = entry.slice(equals + 1);
    try { fields[name] = JSON.parse(raw); }
    catch { fields[name] = raw; }
  }
  return fields;
}

/**
 * One work item by the reference a person has: a native work id, a uid or its prefix, or the
 * identifier the item's own tracker gave it (a beads id such as `madarch-7dihq`). The store keeps
 * that identifier as the item's external reference, so the list answers where the id cannot.
 */
async function workItemOf(product: KnowledgeProduct, reference: string) {
  try {
    return (await product.workView(reference)).item!;
  } catch (error) {
    const listed = (await product.workView(undefined, { publishedOnly: true, details: true })).items ?? [];
    const wanted = reference.trim().toLowerCase();
    const hits = listed.filter(item => (item.externalReferences ?? [])
      .some((ref: { system?: string; externalId?: string }) => String(ref.externalId ?? '').toLowerCase() === wanted));
    if (hits.length !== 1) throw error;
    return (await product.workView(hits[0]!.uid)).item!;
  }
}

export async function workCommand(args: readonly string[], io: {
  product?: KnowledgeProduct;
  input?: () => Promise<string>;
  readExport?: (file: string) => Promise<Buffer>;
  output?: (value: string) => void;
  error?: (value: string) => void;
} = {}): Promise<number> {
  const readInput = io.input ?? stdin;
  const work = new Command('madarch work').helpCommand(false).exitOverride()
    .description('List, author and reserve work in the product graph')
    .configureOutput({ outputError: (message, write) => write(`${import.meta.path}:1: ${message}`) });
  let exit = 0;
  const location = (command: Command) => command
    .option('--product <folder>', 'Product folder (defaults to the current product)')
    .option('--home <folder>', 'Products home')
    .option('--json', 'Print one JSON response');

  const run = async <T>(options: Location, operation: (product: KnowledgeProduct) => Promise<T>, publishedOnly = false,
    display?: (answer: T) => string) => {
    let file = resolve(options.product ?? process.cwd(), KINDS_FILE);
    try {
      const folder = entityProductFolder(options.product, process.cwd());
      file = resolve(folder, KINDS_FILE);
      const home = productsHome(process.env, options.home);
      const withProduct = async () => {
        const product = new KnowledgeProduct({ productFolder: folder, storeRoot: knowledgeRootOf(home) });
        try {
          return await operation(product);
        } finally {
          await product.close();
        }
      };
      const answer = io.product !== undefined ? await operation(io.product)
        : publishedOnly ? await withProduct() : await withStorePreparation(home, withProduct);
      const output = options.json !== true && display !== undefined
        ? display(answer) : JSON.stringify(answer, null, options.json === true ? undefined : 2);
      (io.output ?? console.log)(output);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      (io.error ?? console.error)(`${file}:1: ${message}`);
      if (error instanceof EntityIdRefusal && error.status === 409) exit = 3;
      else if (error instanceof WorkQueueRefusal) exit = error.code === 'reservation' ? 5 : 4;
      else if (error instanceof AuthoredRefusal || error instanceof EntityIdRefusal || error instanceof GraphRefusal) exit = 2;
      else exit = 1;
    }
  };

  location(work.command('import-beads').description('Import and reconcile a beads JSONL export')).argument('<path>')
    .action((path: string, options: Location) => run(options, async product => {
      const file = resolve(path);
      if (io.readExport === undefined) throw new AuthoredRefusal(400, `${file}:1: no file reader is available`);
      const lines = parseBeadsExport(await io.readExport(file));
      const report = await product.importBeads(file, lines);
      if (!report.ok) exit = 2;
      return report;
    }, false, report => {
      const row = (title: string, counts: typeof report.tasks) =>
        `${title}: ${counts.inFile} in file, ${counts.inStore} in store, ${counts.skipped} skipped, ${counts.unmapped} unmapped, ${counts.created} created, ${counts.updated} updated`;
      return [
        `Beads import ${report.ok ? 'reconciled' : 'did not reconcile'} ${report.file}`,
        row('Tasks', report.tasks), row('Comments', report.comments), row('Links', report.links),
        ...Object.entries(report.relations).map(([kind, counts]) => row(kind, counts)),
        ...report.diagnostics,
      ].join('\n');
    }));

  location(work.command('list').description('List work ordered by effective priority'))
    .option('--details', 'Include backlog fields and records in the same snapshot')
    .option('--status <status>').option('--priority <priority>').option('--ready').option('--kind <kind>').option('--parent <id>')
    .action((options: Location & { status?: string; priority?: string; ready?: boolean; kind?: string; parent?: string; details?: boolean }) =>
      run(options, async product => {
        const items = (await product.workView(undefined, { publishedOnly: true, details: options.details === true })).items!;
        const parent = options.parent === undefined ? undefined : (await product.workView(options.parent, { publishedOnly: true })).item!.uid;
        return items.filter(item => (options.status === undefined || item.status === options.status)
          && (options.priority === undefined || item.effectivePriority === options.priority)
          && (!options.ready || item.ready) && (options.kind === undefined || item.kind === options.kind)
          && (parent === undefined || item.parent === parent));
      }, true));

  location(work.command('ready').description('Show the ready queue'))
    .action((options: Location) => run(options, async product => {
      const [queue, view] = await Promise.all([product.workQueue(), product.workView()]);
      const summaries = new Map(view.items!.map(item => [item.uid, item]));
      return (await queue.ready()).map(item => summaries.get(item.uid) ?? item);
    }));
  location(work.command('show').description('Show one work item')).argument('<id>')
    .action((id: string, options: Location) => run(options, async product => workItemOf(product, id)));
  location(work.command('create').description('Record a new item and its verbatim request from stdin'))
    .option('--title <title>').option('--kind <kind>', 'Authored work kind')
    .option('--priority <priority>').option('--parent <id>')
    .option('--blocked-by <id>', 'Prerequisite (repeatable)', repeat, [])
    .option('--field <name=value>', 'Additional declared field (repeatable)', repeat, [])
    .action((options: Location & { title?: string; kind?: string; priority?: string; parent?: string; blockedBy: string[]; field: string[] }) =>
      run(options, async product => {
        const input = await readInput();
        const title = options.title ?? input.split('\n').find(line => line.trim() !== '')?.trim() ?? '';
        return product.changeWork({ action: 'create', kind: options.kind, title, words: input === '' ? title : input,
          priority: options.priority, parent: options.parent, blockers: options.blockedBy, fields: fieldsOf(options.field) });
      }));
  location(work.command('claim').description('Reserve work and its subtree')).argument('<id>').option('--override <reason>')
    .option('--allow-blocker <id>', 'Allow a specific verified prerequisite (repeatable)', repeat, [])
    .action((id: string, options: Location & { override?: string; allowBlocker: string[] }) =>
      run(options, async product => product.changeWork({ action: 'claim', id: (await workItemOf(product, id)).uid,
        override: options.override, allowBlockers: options.allowBlocker })));
  location(work.command('release').description('Release a reservation')).argument('<reservation>')
    .action((id: string, options: Location) => run(options, product => product.changeWork({ action: 'release-hold', id })));
  location(work.command('status').description('Change status through the declared workflow')).argument('<id>').argument('<status>')
    .action((id: string, status: string, options: Location) => run(options, async product =>
      product.changeWork({ action: 'status', id: (await workItemOf(product, id)).uid, status })));
  location(work.command('comment').description('Attach a comment read from stdin')).argument('<id>')
    .action((id: string, options: Location) => run(options, async product =>
      product.changeWork({ action: 'add-comment', id: (await workItemOf(product, id)).uid, text: await readInput() })));
  location(work.command('close').description('Move work to a declared closed status')).argument('<id>')
    .action((id: string, options: Location) => run(options, async product =>
      product.changeWork({ action: 'close', id: (await workItemOf(product, id)).uid })));
  location(work.command('label').description('Add or remove the labels of one work item')).argument('<id>')
    .option('--add <label>', 'A label to add (repeatable)', repeat, [])
    .option('--remove <label>', 'A label to remove (repeatable)', repeat, [])
    .action((id: string, options: Location & { add: string[]; remove: string[] }) => run(options, async product => {
      if (options.add.length === 0 && options.remove.length === 0) throw new AuthoredRefusal(400, 'label needs --add or --remove');
      return product.changeWork({ action: 'label', id: (await workItemOf(product, id)).uid, add: options.add, remove: options.remove });
    }));

  try {
    if (args.length === 0) work.outputHelp();
    else await work.parseAsync([...args], { from: 'user' });
    return exit;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    throw error;
  }
}
