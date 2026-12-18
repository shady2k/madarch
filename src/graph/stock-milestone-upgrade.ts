/**
 * Adapt existing products for hierarchy overview stock templates when reading published templates (ALX-4533 / ALX-4536).
 *
 * All template definitions come from `CATALOG_FILES` (`templates/pages/*.yaml`) and all YAML editing goes through
 * `src/page-contract/template.ts`, so this module contains no YAML parser calls and no product kind literals.
 */
import { byCodePoint } from '../model/order.js';
import { kindTypeNameOf } from '../graphql/names.js';
import { pruneUnsupportedStockSections, readTemplate, stripTemplateRecords, type TemplateFile } from '../page-contract/template.js';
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

function stockHierarchyCandidates(): StockHierarchyTemplate[] {
  const all = stockPageTemplates();
  const candidates: StockHierarchyTemplate[] = [];
  for (const { file, body } of all.values()) {
    if (file.records.length === 0) continue;
    if (!file.sections.some((section) => section.query?.includes('relatedHierarchy') ?? false)) continue;
    candidates.push({ template: file, body });
  }
  return candidates.sort((left, right) => byCodePoint(left.template.name, right.template.name));
}

/**
 * Build the synthesized stock hierarchy template body tailored to the active product manifest (pruning optional sections
 * whose GraphQL relation or inline fragment does not exist in `manifest`).
 */
function adaptedStockTemplateBody(rawBody: string, manifest: KindsManifest): string {
  const supportedKinds = new Set([...manifest.kinds.keys()]);
  const supportedTypeNames = new Set([...supportedKinds].map((kind) => kindTypeNameOf(kind)));
  const supportedEdges = new Set([...(manifest.edges?.keys() ?? [])]);
  return pruneUnsupportedStockSections(rawBody, supportedKinds, supportedTypeNames, supportedEdges);
}

/**
 * Inject missing stock hierarchy templates (e.g. milestone overview) on read when the manifest enables their bound
 * kind(s), the base `extends` template is present, and no existing authored template already covers those kinds.
 */
export function adaptStockHierarchyTemplates(
  files: TemplateFile[],
  bodies: Map<string, string>,
  findings: TemplateFinding[],
  manifest: KindsManifest,
): void {
  const byName = new Set(files.map((file) => file.name));
  const stockAll = stockPageTemplates();
  for (const candidate of stockHierarchyCandidates()) {
    const { template, body: rawBody } = candidate;
    if (byName.has(template.name)) continue;
    if (template.extends !== undefined && !byName.has(template.extends)) continue;
    const allKindsEnabled = template.records.every((kindName) => {
      const decl = manifest.kinds.get(kindName);
      return decl !== undefined && decl.templatePolicy !== 'none';
    });
    if (!allKindsEnabled) continue;
    // Do not inject over a custom non-stock template or a customized stock template that explicitly claims any bound kind.
    const claimedElsewhere = files.some((existing) =>
      existing.records.some((kind) => template.records.includes(kind))
      && (!stockAll.has(existing.name) || (bodies.get(existing.name)?.includes('relatedHierarchy') ?? false)),
    );
    if (claimedElsewhere) continue;
    // Re-strip any unmodified legacy stock template in `files` whose old records still overlap.
    for (let i = 0; i < files.length; i += 1) {
      const existing = files[i]!;
      const stockDef = stockAll.get(existing.name);
      if (stockDef === undefined) continue;
      const toStrip = new Set(template.records.filter((kind) => existing.records.includes(kind) && !stockDef.file.records.includes(kind)));
      if (toStrip.size === 0) continue;
      const currentBody = bodies.get(existing.name) ?? '';
      const nextBody = stripTemplateRecords(currentBody, existing.name, toStrip);
      if (nextBody === currentBody) continue;
      const reread = readTemplate(nextBody, { name: existing.name, file: existing.file });
      bodies.set(existing.name, nextBody);
      if (reread.template !== undefined) files[i] = reread.template;
    }
    const adaptedBody = adaptedStockTemplateBody(rawBody, manifest);
    const read = readTemplate(adaptedBody, { name: template.name, file: template.file });
    findings.push(...read.findings);
    bodies.set(template.name, adaptedBody);
    if (read.template !== undefined) files.push(read.template);
    byName.add(template.name);
  }
  files.sort((left, right) => byCodePoint(left.name, right.name));
}
