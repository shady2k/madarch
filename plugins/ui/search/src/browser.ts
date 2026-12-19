import { element, link, type UiComponentContext, type UiComponentRender } from "@madarch/contract-ui";
import { filterHits, hitsFromData, loadHitsFromOperations, type SearchHit } from "./search.ts";

function propString(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function propLimit(props: UiComponentContext["props"]): number {
  const raw = props?.limit;
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : 20;
}

function renderHit(hit: SearchHit): HTMLLIElement {
  const item = element("li");
  item.dataset.searchKind = hit.kind;
  if (hit.operation && hit.id) item.append(link(hit.title, "collection", hit.operation, hit.id));
  else if (hit.operation) item.append(link(hit.title, "operation", hit.operation));
  else item.append(element("span", hit.title));
  if (hit.snippet) item.append(element("p", hit.snippet));
  return item;
}

function renderGroup(kind: "entity" | "glossary", title: string, items: readonly SearchHit[]): HTMLElement {
  const section = element("section");
  section.dataset.searchGroup = kind === "glossary" ? "glossary" : "entities";
  section.append(element("h3", title));
  const list = element("ul");
  for (const item of items) list.append(renderHit(item));
  section.append(list);
  return section;
}

function paintResults(output: HTMLElement, matches: readonly SearchHit[], query: string): void {
  output.replaceChildren();
  if (!query.trim()) return;
  if (!matches.length) {
    output.append(element("p", "No results found."));
    return;
  }
  const entities = matches.filter((hit) => hit.kind === "entity");
  const glossary = matches.filter((hit) => hit.kind === "glossary");
  if (entities.length) output.append(renderGroup("entity", "Entities", entities));
  if (glossary.length) output.append(renderGroup("glossary", "Glossary", glossary));
}

function createRunner(ctx: UiComponentContext, output: HTMLElement, limit: number) {
  const glossaryOp = typeof ctx.props?.glossaryOperation === "string" ? ctx.props.glossaryOperation : undefined;
  const boundHits = ctx.data !== undefined ? hitsFromData(ctx.data, glossaryOp) : undefined;
  let cached: SearchHit[] | undefined = boundHits;
  let pending: AbortController | undefined;

  return {
    sync(query: string): void {
      if (cached) paintResults(output, filterHits(cached, query, limit), query);
    },
    async search(query: string): Promise<void> {
      pending?.abort();
      if (!query.trim()) {
        output.replaceChildren();
        return;
      }
      if (!cached) {
        const controller = (pending = new AbortController());
        const hits = await loadHitsFromOperations(ctx, controller.signal);
        if (controller.signal.aborted || ctx.signal.aborted) return;
        cached = hits;
      }
      paintResults(output, filterHits(cached, query, limit), query);
    },
  };
}

const searchComponent: UiComponentRender = async (ctx) => {
  const root = element("div", undefined, "ui-search");
  const input = element("input");
  const inputId = `ui-search-${ctx.instanceId}`;
  input.id = inputId;
  input.type = "search";
  input.placeholder = propString(ctx.props, "placeholder", "Search entities and glossary…");
  input.setAttribute("aria-label", propString(ctx.props, "label", "Search"));
  input.value = propString(ctx.props, "query", "");

  const output = element("div", undefined, "ui-search-results");
  output.setAttribute("aria-live", "polite");
  const runner = createRunner(ctx, output, propLimit(ctx.props));

  input.addEventListener("input", () => {
    void runner.search(input.value);
  });
  root.append(input, output);
  if (input.value) {
    if (ctx.data !== undefined) runner.sync(input.value);
    else await runner.search(input.value);
  }
  return root;
};

export default searchComponent;
