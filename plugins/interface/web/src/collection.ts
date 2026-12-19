import type { CollectionPresentation } from "@madarch/contract-operations";
import { details } from "./content.ts";
import { element, link, record, text } from "./dom.ts";

interface CollectionOptions {
  readonly name: string;
  readonly metadata: CollectionPresentation;
  readonly id: string | undefined;
  readonly signal: AbortSignal;
  readonly invoke: (operation: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
}

export async function collection(options: CollectionOptions): Promise<HTMLElement> {
  const { name, metadata, id, signal, invoke } = options;
  const container = element("div");
  const detail = metadata.detail;
  if (id !== undefined && detail) {
    const entity = await invoke(detail.operation, { [detail.inputField]: id }, signal);
    container.append(
      link(metadata.label, "collection", name),
      element("h1", entityTitle(entity, id)),
      details(entity, metadata.fields),
    );
    return container;
  }
  const result = await invoke(name, {}, signal);
  const rows = toRows(result);
  container.append(element("h1", metadata.label), collectionView(rows, metadata, name));
  return container;
}

function entityTitle(value: unknown, id: string): string {
  const data = record(value);
  return text(data?.title ?? data?.name ?? id);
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
