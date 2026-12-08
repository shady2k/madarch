#!/usr/bin/env bun
/**
 * `bun run check:catalog` (decision 0033, items 8 to 10): the mechanical check of the entity catalog
 * the starter set holds, run over the starter set exactly as `madarch init` writes it.
 *
 *   bun run check:catalog                    the starter set, written into a temporary product and checked
 *   bun run check:catalog --folder <folder>  the catalog of a product folder that already exists
 *
 * The command reads the manifest the way the wiki reads it — the same reader
 * (`src/product/manifest/kinds.ts`, with the shared catalogue validator)
 * and reports the catalog's own findings only:
 * the product's documents and their expectations are the product's matter,
 * not the catalog's. A finding is printed as `<full path>:<line>: <the words>`,
 * naming the kind it is about, and the command exits 1; a run that finds
 * nothing names the counts and exits 0. Arguments it does not understand
 * exit 2.
 *
 * The product's page templates are read with the reader and the resolver a served
 * page uses, without a fill and without a database (ALX-2784, PR B): the template's
 * own refusals, its inheritance's, a query that asks only `__typename`, a `facts`
 * section standing beside another, and a template that replaces the page's standard
 * `diagram` with a component of its own. Each of them names the file and the line.
 * The template files are found and named by the one discovery the publication reads
 * (ALX-2806, finding 3): every `.yaml` or `.yml` file below `templates/`, a nested
 * folder's included.
 *
 * A temporary product is removed whatever the run answered, a refusal included, and
 * the command's exit code is returned after the removal (ALX-2806, finding 8): a red
 * run leaves no `madarch-catalog-*` folder behind.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { deferredEdgesOf, readKinds } from '../src/product/manifest/kinds.js';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { STARTER_TEMPLATES } from '../src/knowledge/starter-templates.js';
import { readTemplate, templatePathsBelow, type TemplateFile } from '../src/page-contract/template.js';
import type { TemplateFinding } from '../src/page-contract/validate.js';
import { templateContractFindings } from './check/templates/contract.js';
import { checkStarterTemplate } from './template-check.js';

const USAGE = 'usage: bun run check:catalog [--folder <product folder>]';

/** Every file of the folder as a path relative to it, in one posix spelling: the publication skips a symbolic link, and so does this walk. */
function filesBelow(folder: string, directory = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(folder, directory), { withFileTypes: true })) {
    const path = directory === '' ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) found.push(...filesBelow(folder, path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

/**
 * The template files of a product folder, found and named as the publication finds them (ALX-2806, finding 3): a file the
 * reader refuses is a finding of its own. A product with no templates folder holds none.
 */
function templateFilesOf(folder: string): { files: TemplateFile[]; findings: TemplateFinding[] } {
  const findings: TemplateFinding[] = [];
  const files: TemplateFile[] = [];
  for (const { name, path } of templatePathsBelow(filesBelow(folder))) {
    const read = readTemplate(readFileSync(join(folder, path), 'utf8'), { name, file: join(folder, path) });
    findings.push(...read.findings);
    if (read.template !== undefined) files.push(read.template);
  }
  return { files, findings };
}

function fail(message: string): never {
  console.error(`${resolve(process.argv[1] ?? 'scripts/check-catalog.ts')}:1: ${message}`);
  process.exit(2);
}

/**
 * A temporary product the starter set writes: a seed that fails removes the folder it began (ALX-2806, finding 8), so a
 * preparation error leaves no `madarch-catalog-*` folder behind either.
 */
export function temporaryStarterProduct(seed: (folder: string) => void = seedStarterSet): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-catalog-'));
  try {
    seed(folder);
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return folder;
}

/** The folder named after `--folder`, or a temporary product holding the starter set. */
function folderOf(argv: readonly string[]): { folder: string; temporary: boolean } {
  const { tokens } = parseArgs({
    args: [...argv],
    options: { folder: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  let named: string | undefined;
  for (const token of tokens) {
    if (token.kind === 'positional' || token.kind === 'option-terminator') fail(`the argument ${JSON.stringify(token.kind === 'positional' ? token.value : '--')} is not one this command knows; --help lists them`);
    if (token.name === 'help') {
      console.log(USAGE);
      process.exit(0);
    }
    // The refusal names the word the caller wrote, `--typo=value` whole: a token carries the option's name, not the word.
    if (token.name !== 'folder') fail(`the argument ${JSON.stringify(argv[token.index])} is not one this command knows; --help lists them`);
    if (typeof token.value !== 'string' || token.value.startsWith('--')) fail('--folder names the product folder to check, and none was given');
    named = token.value;
  }
  if (named !== undefined) return { folder: resolve(named), temporary: false };
  return { folder: temporaryStarterProduct(), temporary: true };
}

/**
 * Checks one product folder and answers the exit code: 1 for a finding, 0 for a clean product. A temporary product is
 * removed in the `finally`, so a refusal no longer ends the process before the removal (ALX-2806, finding 8).
 */
export function checkCatalog(folder: string, options: { readonly temporary?: boolean } = {}): number {
  try {
    const read = readKinds(folder);
    if (!read.present) {
      console.error(`${join(folder, 'madarch', 'catalog.yaml')}:1: the product holds no kinds manifest, and the starter set writes one`);
      return 2;
    }
    const manifest = read.manifest;
    let failed = false;
    // Every finding of the manifest is the catalog check's, except the ones that say what a product's documents
    // lack: a product made a minute ago holds no documents, and those findings are the wiki's answer to its reader.
    const documentExpectation = '"documents.expect" names the kind';
    // The workflows manifest has a check of its own (`bun run check:workflows`), and its findings stand with the
    // manifest's for the Problems page: this command reports the catalog's, and the workflow's are not its matter.
    const workflowsFile = manifest.workflows?.file;
    for (const finding of manifest.findings) {
      if (finding.message.startsWith(documentExpectation)) continue;
      if (workflowsFile !== undefined && finding.file === workflowsFile) continue;
      console.error(`${finding.file}:${finding.line}: ${finding.message}`);
      failed = true;
    }
    // A manifest with no catalog is a finding of its own, at the manifest's first line: its other findings are already
    // printed above, so a reader sees what the manifest says as well as what it lacks.
    const catalog = manifest.catalog;
    if (catalog === undefined) {
      console.error(`${manifest.file}:1: the manifest declares no "catalog", and the starter set holds the whole entity catalog`);
      if (manifest.findings.length === 0) console.error(`${manifest.file}:1: and it holds no finding of its own to read`);
      return 1;
    }
    // A page kind the catalog holds and the wiki does not show is a kind whose own page fields were refused: the
    // manifest's finding names the field, and the catalog's check says the page is missing rather than passing quietly.
    for (const entry of catalog.kinds.values()) {
      if (entry.templatePolicy === 'none' || manifest.kinds.has(entry.name)) continue;
      const why = manifest.findings.find((finding) => finding.message.startsWith(`kind "${entry.name}":`));
      console.error(`${manifest.file}:${entry.line}: kind "${entry.name}": its page is not read${why === undefined ? '' : `: ${why.message}`}`);
      failed = true;
    }
    const deferred = deferredEdgesOf(manifest);
    console.log(`catalog: ${deferred.length} edges waiting for a page kind`);
    for (const edge of deferred) console.log(`${manifest.file}:${edge.line}: edge "${edge.name}": waiting for a page kind`);
    const areas = [...manifest.groups.values()].filter((group) => group.parent === undefined);
    const subgroups = [...manifest.groups.values()].filter((group) => group.parent !== undefined);
    const kinds = [...catalog.kinds.values()];
    const shown = kinds.filter((kind) => kind.templatePolicy !== 'none');
    console.log(
      `catalog: ${areas.length} areas, ${subgroups.length} subgroups, ${kinds.length} kinds (${shown.length} with a page of their own or a member's row); ${manifest.file}`,
    );
    // Every declared template writes a manifest the wiki reads with no finding, and it declares exactly the kinds the
    // template names: a template that drops a kind its pages need, or adds one it does not, fails here.
    for (const template of STARTER_TEMPLATES) {
      const checked = checkStarterTemplate(template);
      for (const problem of checked.problems) console.error(problem);
      if (!checked.ok) { failed = true; continue; }
      console.log(checked.kinds.length === 0
        ? `template ${template.id}: no manifest, the product starts from scratch`
        : `template ${template.id}: ${String(checked.kinds.length)} kinds, no finding`);
    }
    // The page contract's static rules over the product's own templates (ALX-2784, PR B): a page is read the way a served
    // page is, after inheritance, so a template that breaks the picture, a grid or an honest query is refused here.
    const templates = templateFilesOf(folder);
    const templateProblems = templateContractFindings(templates.files, templates.findings);
    for (const finding of templateProblems) console.error(`${finding.file}:${String(finding.line)}: ${finding.message}`);
    if (templateProblems.length > 0) failed = true;
    return failed ? 1 : 0;
  } finally {
    if (options.temporary === true) rmSync(folder, { recursive: true, force: true });
  }
}

function main(): number {
  const { folder, temporary } = folderOf(process.argv.slice(2));
  return checkCatalog(folder, { temporary });
}

if (import.meta.main) process.exit(main());
