import { element, link, record, text, type RelationPanel, type RelationReference } from "@madarch/contract-ui";

function reference(value: unknown): RelationReference | undefined {
  const row = record(value);
  if (typeof row?.id !== "string") return undefined;
  return {
    id: row.id,
    ...(typeof row.collection === "string" ? { collection: row.collection } : {}),
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    ...(typeof row.relation === "string" ? { relation: row.relation } : {}),
  };
}

function relationItem(entry: unknown): HTMLLIElement {
  const target = reference(entry);
  if (!target) return element("li", text(entry));
  const label = target.label ?? target.id;
  const item = element("li");
  if (target.collection) item.append(link(label, "collection", target.collection, target.id));
  else item.textContent = label;
  if (target.relation) item.append(document.createTextNode(` (${target.relation})`));
  return item;
}

function group(label: string, references: unknown): HTMLElement {
  const section = element("section", undefined, "record-section");
  section.append(element("h2", label));
  const list = element("ul");
  const entries: unknown[] = Array.isArray(references) ? references : [];
  for (const entry of entries) {
    list.append(relationItem(entry));
  }
  section.append(list.childElementCount ? list : element("p", "No links."));
  return section;
}

export default function relations(panel: RelationPanel): HTMLElement {
  const node = element("aside");
  node.setAttribute("aria-label", "Relations");
  node.append(group("Outgoing links", panel.outgoing), group("Backlinks", panel.incoming));
  return node;
}
