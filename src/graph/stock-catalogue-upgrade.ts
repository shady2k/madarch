/**
 * The catalogue template the previous engine shipped, adapted while the published templates are read.
 *
 * That body bound the `catalogue` section without a query, so the component read the frame's compact navigation: a
 * product that started before the index existed lists only the kinds it holds, and after the new engine reached it the
 * section would answer nothing and the page would hold a loading shape for ever. The shipped body gains the section's own
 * root selection here, beside the reader that already adapts the two previous diagram bindings
 * (`src/graph/stock-erd-upgrade.ts`) and through the page contract's one template reader, which owns the parsing of a
 * template body: the product's authored YAML and its pinned graph evidence keep their original bytes — the adaptation
 * happens on the way out of the graph, never by rewriting the product's files, so an edited template keeps every edit.
 *
 * The body's header is adapted in the same pass (ALX-3088): it named the page by the home entity's label — the product's
 * own name — and the catalogue now takes its one heading and its trail's first stop from the template, so a product served
 * by this engine reads «Каталог сущностей» above its own filters without rewriting its file.
 */
import { readTemplate, upgradeLegacyCatalogue, upgradeLegacyCatalogueHeader } from '../page-contract/template.js';
import { CATALOG_FILES } from '../knowledge/catalog-assets.js';

/** The template the starter set ships as the catalogue page, and the section whose selection it now states. */
const STOCK_TEMPLATE = 'catalogue';

/**
 * Adapt the previously shipped catalogue binding: the stock template's catalogue section, written without a query or an
 * `on`, gains the stock body's own root selection; the stock header stops naming the page by the product's own name. A
 * section the product already gave a query keeps it, a product that moved or removed a section keeps its shape, and a body
 * the reader cannot parse is left to the template diagnostics.
 */
export function upgradeStockCatalogue(name: string, body: string): string {
  if (name !== STOCK_TEMPLATE) return body;
  const stock = readTemplate(CATALOG_FILES[`templates/pages/${STOCK_TEMPLATE}.yaml`]!, { name }).template;
  const section = stock?.sections.find((one) => one.id === STOCK_TEMPLATE && one.component === 'catalogue');
  const query = section?.query;
  const withIndex = query === undefined ? body : upgradeLegacyCatalogue(body, name, { id: STOCK_TEMPLATE, component: 'catalogue', query });
  return upgradeLegacyCatalogueHeader(withIndex, name);
}
