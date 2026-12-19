import { element, link, record, text, type CollectionPage } from "@madarch/contract-ui";
type CollectionPresentation = CollectionPage["metadata"];

export default async function collection({
  operation,
  metadata,
  signal,
  invoke,
}: CollectionPage): Promise<HTMLElement> {
  const container = element("div");
  const rows = toRows(await invoke(operation, {}, signal));
  container.append(element("h1", metadata.label), collectionView(rows, metadata, operation));
  return container;
}

function toRows(value: unknown): Record<string, unknown>[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) throw new Error("The collection operation must return an array or items.");
  return items.map((item: unknown) => record(item) ?? { value: item });
}

function rowView(row: Record<string, unknown>, metadata: CollectionPresentation, name: string): HTMLTableRowElement {
  const line = element("tr");
  const id = metadata.detail && row[metadata.detail.idField];
  for (const [index, key] of metadata.columns.entries()) {
    const cell = element("td");
    const label = text(row[key]);
    if (index === 0 && typeof id === "string") cell.append(link(label, "collection", name, id));
    else cell.textContent = label;
    line.append(cell);
  }
  return line;
}

function tableView(rows: readonly Record<string, unknown>[], metadata: CollectionPresentation, name: string) {
  const scroll = element("div", undefined, "table-scroll");
  const table = element("table");
  const header = table.createTHead().insertRow();
  for (const column of metadata.columns) {
    const cell = element("th", column);
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  const count = element("p");
  const refresh = (query: string) => {
    const matches = rows.filter((row) => text(row).toLowerCase().includes(query));
    count.textContent = matches.length === 0 ? "No matching records." : `${String(matches.length)} records`;
    body.replaceChildren(...matches.map((row) => rowView(row, metadata, name)));
  };
  scroll.append(table, count);
  refresh("");
  return { scroll, refresh };
}

function collectionView(rows: Record<string, unknown>[], metadata: CollectionPresentation, name: string): HTMLElement {
  const section = element("section");
  if (!rows.length) {
    section.append(element("p", "This collection is empty."));
    return section;
  }
  const search = element("input");
  search.type = "search";
  search.placeholder = "Filter loaded records";
  search.setAttribute("aria-label", "Filter loaded records");
  const { scroll, refresh } = tableView(rows, metadata, name);
  search.addEventListener("input", () => {
    refresh(search.value.trim().toLowerCase());
  });
  section.append(search, scroll);
  return section;
}
