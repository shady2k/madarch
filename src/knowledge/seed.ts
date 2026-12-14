import { existingStarterCatalogue } from '../product/manifest.js';
import { withSpanSync } from '../obs/trace.js';
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { CATALOG_KINDS, CATALOG_KIND_FILES, CATALOG_RAW_KINDS, type CatalogKindData } from './catalog-starter.js';
import { stringify } from 'yaml';
import { CATALOG_FILES, embeddedCatalogueValue } from './catalog-assets.js';
import { STARTER_WORKFLOWS } from './starter-workflows.js';
import { DEFAULT_STARTER_TEMPLATE, kindClosure, starterTemplateOf, type StarterTemplate } from './starter-templates.js';
import { BUNDLED_PLUGINS, bundledPluginFiles, type BundledPlugin } from '../plugin/bundled.js';
import { WORKFLOWS_FILE } from '../product/manifest/workflows.js';
import { MANIFEST_CONTRACT } from '../graph/manifest-contract.js';
import { withAssertionContract } from '../graph/system-contract.js';

/**
 * The starter set `madarch init --template everything` writes into a product (decision 0029): the
 * kinds manifest, the plugins and the workflows a first fill reads. From the first commit they are
 * the product's own files: the engine reads them and holds no page of its own, and a page is the
 * product's template under `templates/` (decision 0036, section 6).
 */

/** A starter file: its path in the product repository and its text. */
export interface StarterFile {
  path: string;
  /** The file's text; a file that is not text answers an empty text and its `bytes`. */
  content: string;
  /** The bytes of a file the product copies as it is (a plugin's WebAssembly module). */
  bytes?: Uint8Array;
}


/**
 * The groups of the navigation and the catalogue, as the catalog declares them: an area, then its subgroups. The
 * engine holds none of them; the product's manifest names every one.
 */
interface CatalogMetadata {
  groups: Record<string, { parent?: string }>;
  roles: Record<string, { lead: string[]; open: string[] }>;
  documents: { expect: string[] };
  edges?: { name: string; from: string[]; to: string[] }[];
  'semantic-bindings'?: Record<string, { kind: string; edges?: Record<string, { kind: string; direction: 'from' | 'to' }> }>;
  /** How a source file's records become entities (`mapping:`), by the source system's name (tracker decision Q1.17). */
  mapping?: Record<string, { kind?: unknown; 'external-reference'?: { kind?: unknown }; edges?: Record<string, unknown> }>;
}

const CATALOG_METADATA = embeddedCatalogueValue('catalog.yaml') as CatalogMetadata;

/** The metadata a starter selection uses, read from the catalogue's data, not an engine-owned declaration. */
function catalogMetadata(kinds: readonly CatalogKindData[], values: Readonly<Record<string, unknown>> | undefined, edgeChanges: { readonly omit?: readonly string[]; readonly add: NonNullable<CatalogMetadata['edges']> }): string {
  const names = new Set(kinds.map((kind) => kind.name));
  const used = new Set<string>();
  for (const kind of kinds) {
    let group: string | undefined = kind.group;
    while (group !== undefined && !used.has(group)) {
      used.add(group);
      group = CATALOG_METADATA.groups[group]?.parent;
    }
  }
  const audiences = new Set(kinds.flatMap((kind) => {
    const declaration = CATALOG_RAW_KINDS[kind.name]! as {
      audience?: string[]; facts?: { audience?: string[] }[];
    };
    return [...(declaration.audience ?? []), ...(declaration.facts ?? []).flatMap((fact) => fact.audience ?? [])];
  }));
  // Protected graph kinds exist independently of the product's catalogue selection.
  const endpoints = new Set([...names, ...MANIFEST_CONTRACT.vertex.map((kind) => kind.name), ...withAssertionContract({ vertex: [], edge: [], dictionary: [] }).vertex.map((kind) => kind.name)]);
  // A partial product declares only its retained relation endpoints, including the kinds its semantic roles name.
  const activeEdges = [...(CATALOG_METADATA.edges ?? []).filter(edge => !edgeChanges.omit?.includes(edge.name)), ...edgeChanges.add];
  const edges = activeEdges.map((edge) => ({
    ...edge,
    from: edge.from.filter((name) => name === 'any' || endpoints.has(name)),
    to: edge.to.filter((name) => name === 'any' || endpoints.has(name)),
  })).filter((edge) => edge.from.length > 0 && edge.to.length > 0);
  const semanticBindings = Object.fromEntries(Object.entries(CATALOG_METADATA['semantic-bindings'] ?? {})
    .filter(([, binding]) => names.has(binding.kind) && Object.values(binding.edges ?? {}).every((role) => {
      const edge = edges?.find((edge) => edge.name === role.kind);
      return edge?.[role.direction].some((name) => name === 'any' || name === binding.kind) === true;
    })));
  // A mapping names the kinds its records become and the external reference that keeps their source identity: a partial
  // product that declares no such kind gets no mapping, and one that does keeps its block as declared.
  const mappings = Object.fromEntries(Object.entries(CATALOG_METADATA.mapping ?? {})
    .filter(([, source]) => typeof source.kind === 'string' && names.has(source.kind)
      && typeof source['external-reference']?.kind === 'string' && names.has(source['external-reference'].kind)
      && Object.values(source.edges ?? {}).every((edge) => typeof edge === 'string' && edges.some((one) => one.name === edge))));
  return stringify({
    ...CATALOG_METADATA,
    groups: Object.fromEntries(Object.entries(CATALOG_METADATA.groups).filter(([name]) => used.has(name))),
    documents: { ...CATALOG_METADATA.documents, expect: CATALOG_METADATA.documents.expect.filter((name) => names.has(name)) },
    roles: Object.fromEntries(Object.entries(CATALOG_METADATA.roles)
      .map(([name, role]) => [name, { ...role, lead: role.lead.filter((group) => used.has(group)) }] as const)
      .filter(([name, role]) => role.lead.length > 0 || audiences.has(name))),
    edges,
    'semantic-bindings': semanticBindings,
    mapping: mappings,
    ...(values === undefined || Object.keys(values).length === 0 ? {} : { values }),
  });
}

function workflowsManifest(): string {
  const lines: string[] = [
    "# The workflows this product runs (decision 0033, items 1 and 2). A workflow is a named set of the engine's stage",
    "# ids; the stages' capabilities give the order, so no edge is declared here. A workflow's status says what the",
    "# engine can do with it today:",
    "#   implemented  every stage it names is one the engine's stage registry holds, and every required input of those",
    "#                stages is produced by another stage of the workflow",
    "#   planned      the engine has no stage for it yet: it may name no stages, and a stage it names must still be one",
    "#                the registry holds",
    "# The stages a run enables from its workflow are the orchestrator's (madarch-8bdc.2.5 and later); this file is the",
    "# product's own from the first commit, so a product edits it to run the stages it needs.",
    "workflows:",
  ];
  const stageList = (stages: readonly string[]): string[] => (stages.length === 0 ? ['    stages: []'] : ['    stages:', ...stages.map((stage) => `      - ${stage}`)]);
  for (const workflow of STARTER_WORKFLOWS) {
    if (workflow.name === 'branch-worktree') lines.push('  # Planned: a branch or a worktree\'s own base, overlay and publication namespace (0033, item 26) has no stage yet.');
    if (workflow.name === 'history-point') lines.push('  # Planned: materialising a merge-base the graph does not hold as a chosen point (0030) has no stage yet.');
    if (workflow.name === 'first-fill') lines.push('  # The whole walk: every stage the fill registers today, the deterministic stages and the agent stages.');
    if (workflow.name === 'update-by-commit') lines.push('  # Planned: no commit hook, background pick-up or per-file change set exists yet (0033, item 25).');
    lines.push(`  ${workflow.name}:`, `    status: ${workflow.status}`, ...stageList(workflow.stages));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Whether a plugin belongs to a product of these kinds: a plugin that fills the catalogue belongs to one that reads
 * graph kinds at all, and every plugin needs the kinds it reads to be declared — a product without them cannot answer it.
 */
function pluginFits(plugin: BundledPlugin, names: ReadonlySet<string>, kinds: readonly CatalogKindData[]): boolean {
  if (!pluginInputsOf(plugin).every((kind) => names.has(kind))) return false;
  return pluginUsesCatalogue(plugin) ? kinds.some((kind) => kind.source === 'graph') : pluginOutputsOf(plugin).some((kind) => names.has(kind));
}

/** Plugin declarations follow the bundled plugins' own contracts and closures. */
function pluginManifest(kinds: readonly CatalogKindData[]): Record<string, unknown>[] {
  const names = new Set(kinds.map((kind) => kind.name));
  return BUNDLED_PLUGINS.filter((plugin) => pluginFits(plugin, names, kinds))
    .map((plugin) => ({ id: plugin.id, version: Number(plugin.version.split('.')[0]), path: plugin.folder,
      inputs: pluginInputsOf(plugin), outputs: pluginOutputsOf(plugin).filter((kind) => names.has(kind)), closure: [...plugin.files, ...plugin.dependencies].map((file) => `${plugin.folder}/${file.path}`) }));
}

/** The plugin lock's text (decision 0035, item 20): each bundled plugin's exact version and closure hash. */
function pluginLockText(plugins: readonly BundledPlugin[]): string {
  const lines = [
    '# The plugins this product runs (decision 0035, item 20): each one\'s exact version and the hash of its closure.',
    '# A fill runs exactly what this lock names. A changed closure needs a person\'s approval before it runs.',
    '# The packages its declared dependencies make are not in this repository (madarch-64o5.72): madarch restores them',
    '# from its own release into the machine store, and the hash below is what the run holds them to.',
    'plugins:',
  ];
  for (const plugin of plugins) lines.push(`  - { id: ${plugin.id}, version: ${plugin.version}, closure: ${plugin.hash}, path: ${plugin.folder} }`);
  return `${lines.join('\n')}\n`;
}

/** Whether the bundled plugin fills the catalogue rather than a fixed set of output kinds. */
function pluginUsesCatalogue(plugin: BundledPlugin): boolean {
  const held = plugin.files.find((file) => file.path === 'plugin.json')?.content;
  if (typeof held !== 'string') throw new Error(`src/knowledge/seed.ts:1: the bundled plugin ${plugin.id} carries no plugin.json text`);
  const manifest = JSON.parse(held) as { agent?: { catalogue?: boolean } };
  return manifest.agent?.catalogue === true;
}

/** The input kinds each bundled plugin declares for its output-scoped reads. */
function pluginInputsOf(plugin: BundledPlugin): string[] {
  const held = plugin.files.find((file) => file.path === 'plugin.json')?.content;
  if (typeof held !== 'string') throw new Error(`src/knowledge/seed.ts:1: the bundled plugin ${plugin.id} carries no plugin.json text`);
  const manifest = JSON.parse(held) as { produces: { reads?: (string | { kind: string })[] }[] };
  return [...new Set(manifest.produces.flatMap((output) => (output.reads ?? []).map((read) => typeof read === 'string' ? read : read.kind)))];
}

/** The output kinds a bundled plugin's own contract declares. */
function pluginOutputsOf(plugin: BundledPlugin): string[] {
  const held = plugin.files.find((file) => file.path === 'contract.json')?.content;
  if (typeof held !== 'string') throw new Error(`src/knowledge/seed.ts:1: the bundled plugin ${plugin.id} carries no contract.json text to name its output kinds from`);
  const contract = JSON.parse(held) as { outputs: { vertices: { kind: string }[] } };
  return contract.outputs.vertices.map((vertex) => vertex.kind);
}

/**
 * The starter files one template writes: its manifest's kinds, and the page templates, the plugins and the workflows
 * those kinds use, and nothing they do not. A template that declares no kinds writes nothing at all — the person starts
 * from a product with no manifest.
 */
/** The catalogue kinds one template declares, in the catalogue's order; none when it declares no manifest. */
export function starterKindNames(template: StarterTemplate): readonly string[] {
  if (template.kinds === 'none') return [];
  if (template.kinds === 'all') return CATALOG_KINDS.map((kind) => kind.name);
  const names = new Set<string>();
  for (const selector of template.kinds) {
    const prefix = selector.replace(/\/$/, '') + '/';
    const matches = CATALOG_KINDS.filter((kind) => kind.name === selector || CATALOG_KIND_FILES[kind.name]?.startsWith(prefix));
    if (matches.length === 0) throw new Error(`catalog/templates/${template.id}.yaml:1: unknown kind or folder ${JSON.stringify(selector)}`);
    for (const kind of matches) names.add(kind.name);
  }
  // A template that names kinds names what they rest on too: a manifest that declares code.repository without
  // product-profile would refuse its own derives-from.
  const derivesFrom = new Map(CATALOG_KINDS.map((kind) => [kind.name, kind.derivesFrom ?? []]));
  const needed = new Set(kindClosure(names, (name) => derivesFrom.get(name)));
  return CATALOG_KINDS.filter((kind) => needed.has(kind.name)).map((kind) => kind.name);
}

/** The kinds one template's manifest shows as pages: the catalogue kinds whose template policy is not `none`. */
export function starterPageKindNames(template: StarterTemplate): readonly string[] {
  const named = new Set(starterKindNames(template));
  return CATALOG_KINDS.filter((kind) => named.has(kind.name) && kind.policy !== 'none').map((kind) => kind.name);
}

/** The page templates every product is made with (decision 0036, section 6): one file under its `templates/` folder. */
export const STARTER_PAGE_TEMPLATES: readonly StarterFile[] = Object.entries(CATALOG_FILES)
  .filter(([path]) => path.startsWith('templates/pages/'))
  .map(([path, content]) => ({ path: `templates/${path.slice('templates/pages/'.length)}`, content }));

export function starterFilesFor(template: StarterTemplate, language?: 'en' | 'ru'): readonly StarterFile[] {
  // A product with no manifest still opens pages: the base templates are written with every starter.
  if (template.kinds === 'none') return [...STARTER_PAGE_TEMPLATES];
  const kinds = template.kinds === 'all' ? undefined : starterKindNames(template);
  const chosen = kinds === undefined ? CATALOG_KINDS : CATALOG_KINDS.filter((kind) => kinds.includes(kind.name));
  const names = new Set(chosen.map((kind) => kind.name));
  const plugins = BUNDLED_PLUGINS.filter((plugin) => pluginFits(plugin, names, chosen));
  const profile = template.catalogue;
  const values = template.values ?? (profile?.['values-from'] === undefined ? undefined : starterTemplateOf(profile['values-from'])?.values);
  const profileFile = (name: string): string => {
    const path = `templates/${template.id}/${name}`;
    const text = CATALOG_FILES[path];
    if (text === undefined) throw new Error(`catalog/templates/${template.id}.yaml:1: no catalogue file ${path}`);
    return text;
  };
  const catalogue = (language === undefined ? '' : stringify({ language })) + catalogMetadata(chosen, values, {
    ...(profile?.['omit-edges'] === undefined ? {} : { omit: profile['omit-edges'] }),
    add: (profile?.edges ?? []).map(file => embeddedCatalogueValue(`templates/${template.id}/${file}`) as NonNullable<CatalogMetadata['edges']>[number]),
  });
  // A workflow is the fill's stage set; only a kind read from a code repository needs one, and a tracker needs none.
  const workflows = chosen.some((kind) => kind.source === 'graph');
  return [
    { path: 'madarch/catalog.yaml', content: catalogue + (plugins.length === 0 ? '' : stringify({ plugins: pluginManifest(chosen) })) },
    ...chosen.map((kind) => {
      const original = CATALOG_KIND_FILES[kind.name]!;
      const replacement = profile?.kinds?.[kind.name];
      return { path: `madarch/kinds/${original}`, content: replacement === undefined ? CATALOG_FILES[original]! : profileFile(replacement) };
    }),
    ...(plugins.length === 0 ? [] : [{ path: 'madarch/plugins.lock', content: pluginLockText(plugins) }]),
    ...(workflows ? [{ path: WORKFLOWS_FILE, content: workflowsManifest() }] : []),
    ...STARTER_PAGE_TEMPLATES,
    ...bundledPluginFiles()
      .filter((file) => plugins.some((plugin) => file.path.startsWith(`${plugin.folder}/`)))
      .map((file) => ({ path: file.path, content: file.content, ...(file.bytes === undefined ? {} : { bytes: file.bytes }) })),
  ];
}

/** The files the default template writes: the whole starter set, as the first products were made. */
export const STARTER_FILES: readonly StarterFile[] = starterFilesFor(starterTemplateOf(DEFAULT_STARTER_TEMPLATE)!);

/**
 * Writes one template's files into a product that has none: the files that are absent, never one that is there. Answers
 * the paths it wrote. An error names the file that could not be written.
 */
export function seedStarterSet(productFolder: string, templateId: string = DEFAULT_STARTER_TEMPLATE, templates?: readonly StarterTemplate[], language?: 'en' | 'ru'): string[] {
  const template = starterTemplateOf(templateId, templates);
  if (template === undefined) throw new Error(`src/knowledge/seed.ts:1: no starter template is declared with the id ${JSON.stringify(templateId)}`);
  // The default template's files are the constant the tests and the catalog check read the starter set through.
  const files = templates === undefined && template.id === DEFAULT_STARTER_TEMPLATE && language === undefined
    ? STARTER_FILES : starterFilesFor(template, language);
  if (template.catalogue !== undefined) {
    const existing = existingStarterCatalogue(productFolder, Object.keys(template.catalogue.kinds ?? {}).map(kind => CATALOG_KIND_FILES[kind]!));
    if (existing !== undefined) throw new Error(`${existing}:1: template ${template.id} requires a new product catalogue`);
  }
  const written: string[] = [];
  const root = realpathSync(productFolder);
  withSpanSync('seed.write', { 'file.path': productFolder, 'seed.files': files.length }, () => {
    for (const starter of files) {
      const target = join(productFolder, starter.path);
      if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false }) !== undefined) continue;
      // A folder of the product that is a link out of it would take the file somewhere else: refused, naming it.
      let ancestor = dirname(target);
      while (!existsSync(ancestor)) ancestor = dirname(ancestor);
      const real = realpathSync(ancestor);
      if (real !== root && !real.startsWith(`${root}${sep}`)) {
        throw new Error(`src/knowledge/seed.ts: ${ancestor} is a link to ${real}, outside the product ${productFolder}: ${target} was not written, and the starter set is not given to this product`);
      }
      try {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, starter.bytes ?? starter.content, { flag: 'wx' });
      } catch (error) {
        throw new Error(`src/knowledge/seed.ts: ${target} could not be written to give the product its starter set: ${(error as Error).message}`);
      }
      written.push(starter.path);
    }
  });
  return written;
}

