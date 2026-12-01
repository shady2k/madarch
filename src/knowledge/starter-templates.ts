/** Starter template menu and selection, read from the repository's bundled catalog/templates/*.yaml files. */
import { parseCatalogYaml } from '../product/manifest/kinds.js';
import { CATALOG_FILES } from './catalog-assets.js';
import { byCodePoint } from '../model/order.js';

export interface StarterTemplateText {
  readonly en: string;
  readonly ru: string;
}

export interface StarterTemplate {
  /** The id `--template` takes and the menu shows; unique among the declared templates. */
  readonly id: string;
  /** The template's name, in one or two words. */
  readonly title: StarterTemplateText;
  /** One line for the menu: what the product is. */
  readonly description: StarterTemplateText;
  /** The kinds the manifest declares: `all` is the whole starter catalogue, `none` writes no manifest at all. */
  readonly kinds: 'all' | 'none' | readonly string[];
  /** Files in this template's own folder used when seeding a fresh catalogue. */
  readonly catalogue?: {
    readonly kinds?: Readonly<Record<string, string>>;
    readonly 'omit-edges'?: readonly string[];
    readonly edges?: readonly string[];
    readonly 'values-from'?: string;
  };
  /** The starter value sets the template declares, as the manifest writes them under `values:`. */
  readonly values?: Readonly<Record<string, unknown>>;
}

/** Templates are repository data, embedded together with the catalogue for offline creation. */
const declaredTemplates = Object.entries(CATALOG_FILES)
  .filter(([path]) => /^templates\/[^/]+\.yaml$/.test(path))
  .map(([path, text]) => {
    const value: unknown = parseCatalogYaml(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`catalog/${path}:1: a starter template is a mapping`);
    const data = value as Record<string, unknown>;
    const id = path.slice('templates/'.length, -'.yaml'.length);
    for (const field of ['title', 'description']) {
      const words = data[field] as Record<string, unknown> | undefined;
      if (words === undefined || typeof words.en !== 'string' || typeof words.ru !== 'string') throw new Error(`catalog/${path}:1: ${field} names the template in en and ru`);
    }
    if (data.id !== id || typeof data.order !== 'number' || (data.kinds !== 'all' && data.kinds !== 'none' && (!Array.isArray(data.kinds) || !data.kinds.every((kind) => typeof kind === 'string')))) throw new Error(`catalog/${path}:1: a template declares its file's id, order and kinds (all, none, or kind names/folders)`);
    return { template: { id, title: data.title, description: data.description, kinds: data.kinds, ...(data.values === undefined ? {} : { values: data.values as Record<string, unknown> }), ...(data.catalogue === undefined ? {} : { catalogue: data.catalogue }) } as StarterTemplate, order: data.order, default: data.default === true };
  })
  .sort((a, b) => a.order - b.order || byCodePoint(a.template.id, b.template.id));

export const STARTER_TEMPLATES: readonly StarterTemplate[] = declaredTemplates.map((entry) => entry.template);
const defaults = declaredTemplates.filter((entry) => entry.default);
if (defaults.length !== 1) throw new Error('catalog/templates:1: exactly one starter template must declare default: true');
export const DEFAULT_STARTER_TEMPLATE = defaults[0]!.template.id;

/** The template with this id, or undefined when none is declared; `templates` defaults to the declared data. */
export function starterTemplateOf(id: string, templates: readonly StarterTemplate[] = STARTER_TEMPLATES): StarterTemplate | undefined {
  return templates.find((template) => template.id === id);
}

/** The ids the menu and `--template` accept, in their declared order. */
export function starterTemplateIds(templates: readonly StarterTemplate[] = STARTER_TEMPLATES): string[] {
  return templates.map((template) => template.id);
}

/**
 * The menu's numbered lines, one per declared template, in their declared order and in the reader's language: the data
 * decides what is offered, and each template names itself in both languages it carries (madarch-64o5.84).
 */
export function templateMenuLines(templates: readonly StarterTemplate[] = STARTER_TEMPLATES, language: 'en' | 'ru' = 'en'): string[] {
  return templates.map((template, at) => `  ${at + 1}. ${template.title[language]} — ${template.description[language]}`);
}

/**
 * The kinds a selection needs: every kind it names, then each kind that kind derives from, transitively. A name no
 * declaration holds stays in the result as the prerequisite it is (a protected engine kind); a caller that writes
 * declarations keeps only the kinds it holds. One closure answers both a template's kind selection and the fixtures
 * that narrow the starter catalogue, so neither keeps a smaller set than its kinds rest on.
 */
export function kindClosure(selected: Iterable<string>, derivesFromOf: (kind: string) => readonly string[] | undefined): string[] {
  const held = new Set<string>();
  const pending = [...selected];
  while (pending.length > 0) {
    const kind = pending.pop()!;
    if (held.has(kind)) continue;
    held.add(kind);
    for (const parent of derivesFromOf(kind) ?? []) pending.push(parent);
  }
  return [...held];
}
