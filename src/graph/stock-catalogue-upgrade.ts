/**
 * The catalogue template the previous engine shipped (ALX-3071), adapted while the published templates are read.
 *
 * That body bound the `catalogue` section without a query, so the component read the frame's compact navigation: a
 * product that started before the index existed lists only the kinds it holds, and after the new engine reached it the
 * section would answer nothing and the page would hold a loading shape for ever. The shipped body gains the section's own
 * root selection here, beside the reader that already adapts the two previous diagram bindings
 * (`src/graph/stock-erd-upgrade.ts`): the product's authored YAML and its pinned graph evidence keep their original
 * bytes — the adaptation happens on the way out of the graph, never by rewriting the product's files, so an edited
 * template keeps every edit.
 */
import { isMap, isSeq, parseDocument } from 'yaml';
import { readTemplate } from '../page-contract/template.js';
import { CATALOG_FILES } from '../knowledge/catalog-assets.js';

/** The template the starter set ships as the catalogue page: its previous body is the one that needs the selection. */
const STOCK_TEMPLATE = 'catalogue';

/**
 * Adapt the previously shipped catalogue binding: the `catalogue` section of the stock `catalogue` template, written
 * without a query or an `on`, gains the stock body's own root selection. Nothing else is touched — a section the product
 * already gave a query keeps it, a product that moved or removed the section keeps its shape, and a body the reader
 * cannot parse is left to the template diagnostics.
 */
export function upgradeStockCatalogue(name: string, body: string): string {
  if (name !== STOCK_TEMPLATE) return body;
  const stock = readTemplate(CATALOG_FILES[`templates/pages/${STOCK_TEMPLATE}.yaml`]!, { name }).template;
  const query = stock?.sections.find((section) => section.id === 'catalogue')?.query;
  if (query === undefined) return body;
  const document = parseDocument(body);
  if (document.errors.length > 0 || !isMap(document.contents) || document.get('template') !== name) return body;
  const sections = document.get('sections');
  if (!isSeq(sections)) return body;
  const held = sections.items.find((item) => isMap(item) && item.get('id') === 'catalogue' && item.get('component') === 'catalogue');
  if (!isMap(held)) return body;
  // A section that already reads the graph, or that its product placed on the subject, is the product's own binding.
  if (typeof held.get('query') === 'string' && String(held.get('query')).trim() !== '') return body;
  if (held.get('on') !== undefined) return body;
  held.set('on', 'root');
  held.set('query', query);
  return document.toString();
}
