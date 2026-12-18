/**
 * Adapt existing products for hierarchy overview stock templates when reading published templates (ALX-4533 / ALX-4536).
 *
 * All template definitions come from `CATALOG_FILES` (`templates/pages/*.yaml`) and all YAML editing goes through
 * `src/page-contract/template.ts`, so this module contains no YAML parser calls and no product kind literals.
 */
import { buildSchema, type GraphQLSchema } from 'graphql';
import { byCodePoint } from '../model/order.js';
import { kindTypeNameOf } from '../graphql/names.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { graphqlSchemaOf } from '../graphql/schema.js';
import { injectCatalogHierarchySteps, pruneUnsupportedStockSections, readTemplate, stripTemplateRecords, type TemplateFile } from '../page-contract/template.js';
import type { TemplateFinding } from '../page-contract/validate.js';
import { CATALOG_FILES } from '../knowledge/catalog-assets.js';
import type { KindsManifest } from '../product/manifest/kinds.js';

interface StockHierarchyTemplate {
  readonly template: TemplateFile;
  readonly body: string;
}

const STOCK_PREFIX = 'templates/pages/';
const STOCK_EXT = '.yaml';

function stockPageTemplates(): Map<string, { readonly file: TemplateFile; readonly body: string }> {
  const result = new Map<string, { readonly file: TemplateFile; readonly body: string }>();
  for (const [assetPath, body] of Object.entries(CATALOG_FILES)) {
    if (!assetPath.startsWith(STOCK_PREFIX) || !assetPath.endsWith(STOCK_EXT)) continue;
    const name = assetPath.slice(STOCK_PREFIX.length, -STOCK_EXT.length);
    const read = readTemplate(body, { name, file: `templates/${name}.yaml` });
    if (read.template !== undefined) result.set(name, { file: read.template, body });
  }
  return result;
}

const STOCK_TEMPLATES = stockPageTemplates();

function stockHierarchyCandidates(): StockHierarchyTemplate[] {
  const all = STOCK_TEMPLATES;
  const candidates: StockHierarchyTemplate[] = [];
  for (const { file, body } of all.values()) {
    if (file.records.length === 0) continue;
    if (!file.sections.some((section) => section.query?.includes('relatedHierarchy') ?? false)) continue;
    candidates.push({ template: file, body });
  }
  return candidates.sort((left, right) => byCodePoint(left.template.name, right.template.name));
}

const STOCK_CANDIDATES = stockHierarchyCandidates();
const adaptedByManifest = new WeakMap<KindsManifest, Map<string, string>>();

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(byCodePoint)) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = canonicalJson(entry);
    }
    return out;
  }
  return value;
}

function normalizeQuery(query: string | undefined): string {
  let out = '';
  let inSpace = true;
  for (const ch of query ?? '') {
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (!inSpace) {
        out += ' ';
        inSpace = true;
      }
    } else {
      out += ch;
      inSpace = false;
    }
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out;
}

function templateSignature(file: TemplateFile, ignoredRecords: ReadonlySet<string>): string {
  return JSON.stringify(canonicalJson({
    extends: file.extends ?? null,
    records: file.records.filter((kind) => !ignoredRecords.has(kind)),
    entities: file.entities,
    catalogue: file.catalogue,
    journalLink: file.journalLink ?? null,
    variables: file.variables,
    exclusions: (file.exclusions ?? []).map((one) => one.id),
    modifiers: file.modifiers.map((mod) => ({
      id: mod.id,
      title: mod.title ?? null,
      roles: mod.roles ?? null,
      collapsed: mod.collapsed ?? null,
      after: mod.after ?? null,
    })),
    sections: file.sections.map((section) => ({
      id: section.id,
      component: section.component,
      on: section.on,
      title: section.title ?? null,
      roles: section.roles ?? null,
      after: section.after ?? null,
      replace: section.replace,
      collapsed: section.collapsed ?? null,
      query: normalizeQuery(section.query),
      params: section.params,
    })),
  }));
}

function matchesUnmodifiedStockTemplate(
  existing: TemplateFile,
  stock: TemplateFile,
  candidateRecords: Iterable<string>,
): boolean {
  const ignored = new Set([...candidateRecords].filter((kind) => existing.records.includes(kind) && !stock.records.includes(kind)));
  return templateSignature(existing, ignored) === templateSignature(stock, new Set());
}

/**
 * Build the synthesized stock hierarchy template body tailored to the active product manifest (pruning optional sections
 * whose GraphQL relation, inline fragment, or nested field selections do not exist in `manifest`).
 */

function catalogHierarchyStepsOf(manifest: KindsManifest): { readonly edge: string; readonly direction: 'IN' | 'OUT' }[] {
  const steps: { edge: string; direction: 'IN' | 'OUT' }[] = [];
  const workHierarchy = manifest.semanticBindings?.get('work-queue')?.edges?.['hierarchy'];
  if (workHierarchy !== undefined && manifest.edges?.has(workHierarchy.kind) === true) {
    steps.push({ edge: workHierarchy.kind, direction: workHierarchy.direction === 'to' ? 'OUT' : 'IN' });
  }
  const behaviourEdges = [...(manifest.edges?.values() ?? [])]
    .filter((edge) => edge.behaviour === 'hierarchy')
    .sort((left, right) => byCodePoint(left.name, right.name));
  for (const edge of behaviourEdges) {
    steps.push({ edge: edge.name, direction: 'IN' });
  }
  return steps;
}

function adaptedStockTemplateBody(rawBody: string, manifest: KindsManifest, schema: GraphQLSchema): string {
  const supportedKinds = new Set([...manifest.kinds.keys()]);
  const supportedTypeNames = new Set([...supportedKinds].map((kind) => kindTypeNameOf(kind)));
  const supportedEdges = new Set([...(manifest.edges?.keys() ?? [])]);
  const pruned = pruneUnsupportedStockSections(rawBody, supportedKinds, supportedTypeNames, supportedEdges, schema);
  return injectCatalogHierarchySteps(pruned, catalogHierarchyStepsOf(manifest));
}

/**
 * Inject missing stock hierarchy templates (e.g. milestone overview) on read when the manifest enables their bound
 * kind(s), the base `extends` template is present, and no existing authored or customized template already covers those kinds.
 */
export function adaptStockHierarchyTemplates(
  files: TemplateFile[],
  bodies: Map<string, string>,
  findings: TemplateFinding[],
  manifest: KindsManifest,
): void {
  const byName = new Set(files.map((file) => file.name));
  const stockAll = STOCK_TEMPLATES;
  let adapted = adaptedByManifest.get(manifest);
  if (adapted === undefined) {
    adapted = new Map();
    adaptedByManifest.set(manifest, adapted);
  }
  let compiledSchema: GraphQLSchema | undefined;
  const schemaOfManifest = (): GraphQLSchema => {
    compiledSchema ??= buildSchema(graphqlSchemaOf(publishedManifestOf(manifest)));
    return compiledSchema;
  };
  const adapt = (body: string): string => {
    const cached = adapted.get(body);
    if (cached !== undefined) return cached;
    const result = adaptedStockTemplateBody(body, manifest, schemaOfManifest());
    adapted.set(body, result);
    return result;
  };
  for (const candidate of STOCK_CANDIDATES) {
    const { template, body: rawBody } = candidate;
    if (byName.has(template.name)) continue;
    if (template.extends !== undefined && !byName.has(template.extends)) continue;
    const allKindsEnabled = template.records.every((kindName) => {
      const decl = manifest.kinds.get(kindName);
      return decl !== undefined && decl.templatePolicy !== 'none';
    });
    if (!allKindsEnabled) continue;
    // Do not inject over a custom non-stock template or a stock template that the product customized (even without `relatedHierarchy`).
    const claimedElsewhere = files.some((existing) => {
      if (!existing.records.some((kind) => template.records.includes(kind))) return false;
      const stockDef = stockAll.get(existing.name);
      if (stockDef === undefined) return true;
      return !matchesUnmodifiedStockTemplate(existing, stockDef.file, template.records);
    });
    if (claimedElsewhere) continue;
    // Re-strip only unmodified legacy stock templates in `files` whose old records still overlap.
    for (let i = 0; i < files.length; i += 1) {
      const existing = files[i]!;
      const stockDef = stockAll.get(existing.name);
      if (stockDef === undefined) continue;
      if (!matchesUnmodifiedStockTemplate(existing, stockDef.file, template.records)) continue;
      const toStrip = new Set(template.records.filter((kind) => existing.records.includes(kind) && !stockDef.file.records.includes(kind)));
      if (toStrip.size === 0) continue;
      const currentBody = bodies.get(existing.name) ?? '';
      const nextBody = stripTemplateRecords(currentBody, existing.name, toStrip);
      if (nextBody === currentBody) continue;
      const reread = readTemplate(nextBody, { name: existing.name, file: existing.file });
      bodies.set(existing.name, nextBody);
      if (reread.template !== undefined) files[i] = reread.template;
    }
    const adaptedBody = adapt(rawBody);
    const read = readTemplate(adaptedBody, { name: template.name, file: template.file });
    findings.push(...read.findings);
    bodies.set(template.name, adaptedBody);
    if (read.template !== undefined) files.push(read.template);
    byName.add(template.name);
  }
  const hierarchySteps = catalogHierarchyStepsOf(manifest);
  for (let i = 0; i < files.length; i += 1) {
    const existing = files[i]!;
    const body = bodies.get(existing.name);
    if (body === undefined || !body.includes('relatedHierarchy')) continue;
    const stockDef = stockAll.get(existing.name);
    let nextBody = body;
    if (stockDef !== undefined && matchesUnmodifiedStockTemplate(existing, stockDef.file, [])) {
      nextBody = adapt(nextBody);
    } else if (hierarchySteps.length > 0) {
      nextBody = injectCatalogHierarchySteps(nextBody, hierarchySteps);
    }
    if (nextBody === body) continue;
    const reread = readTemplate(nextBody, { name: existing.name, file: existing.file });
    bodies.set(existing.name, nextBody);
    if (reread.template !== undefined) files[i] = reread.template;
  }
  files.sort((left, right) => byCodePoint(left.name, right.name));
}
