import { alert, element, link, record, text, type ObjectPage } from "@madarch/contract-ui";

export default async function objectPage(page: ObjectPage): Promise<HTMLElement> {
  const { metadata, id, invoke, signal, operation } = page;
  const detail = metadata.detail;
  if (!detail) return alert("This collection has no object page.");
  const response = record(await invoke(detail.operation, { [detail.inputField]: id }, signal));
  if (!response) return alert("This object is unavailable.");
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) return alert("This object is unavailable.");
  const node = element("div");
  node.append(
    link(metadata.label, "collection", operation),
    element("h1", text(detail.titleField ? (entity[detail.titleField] ?? id) : id)),
    fields(entity, page),
  );
  const relations = relationPanel(detail, response, page.relations);
  if (relations) node.append(relations);
  return node;
}

type Detail = NonNullable<ObjectPage["metadata"]["detail"]>;

function relationPanel(detail: Detail, response: Record<string, unknown>, render: ObjectPage["relations"]) {
  const { outgoingField, incomingField } = detail;
  if (!render || (!outgoingField && !incomingField)) return undefined;
  return render({
    outgoing: outgoingField ? response[outgoingField] : undefined,
    incoming: incomingField ? response[incomingField] : undefined,
  });
}

function relationFields(detail?: Detail): readonly (string | undefined)[] {
  return !detail || detail.entityField ? [] : [detail.outgoingField, detail.incomingField];
}

function fields(entity: Record<string, unknown>, page: ObjectPage): HTMLElement {
  const node = element("div");
  const skip = relationFields(page.metadata.detail);
  const formats = page.metadata.fields ?? {};
  for (const [name, value] of Object.entries(entity)) {
    if (skip.includes(name)) continue;
    const section = element("section", undefined, "record-section");
    const format = Object.hasOwn(formats, name) ? formats[name] : undefined;
    section.append(element("h2", name), field(page, value, format));
    node.append(section);
  }
  return node;
}

function field(page: ObjectPage, value: unknown, format?: string): HTMLElement {
  if (format && typeof value === "string") return page.renderBlock(format, value);
  return element(typeof value === "string" ? "p" : "pre", text(value));
}
