import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { marked } from "marked";
import type { CollectionPresentation } from "@madarch/contract-operations";
import { element, link, record, text } from "./dom.ts";

type Fields = NonNullable<CollectionPresentation["fields"]>;
let diagramId = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  suppressErrorRendering: true,
  maxTextSize: 30000,
});

function diagram(source: string): HTMLElement {
  const node = element("div", undefined, "diagram");
  node.append(element("pre", source));
  void drawDiagram(node, source);
  return node;
}

async function drawDiagram(node: HTMLElement, source: string): Promise<void> {
  try {
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
    const sourcePanel = element("details");
    sourcePanel.append(element("summary", "Diagram source"), element("pre", source));
    node.replaceChildren(safe, sourcePanel);
  } catch {
    node.prepend(element("p", "Diagram could not be rendered."));
  }
}

function markdown(source: string): HTMLElement {
  const node = element("article");
  const html = marked.parse(source, { async: false });
  node.append(DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true }));
  for (const block of node.querySelectorAll("pre > code.language-mermaid")) {
    block.parentElement?.replaceWith(diagram(block.textContent));
  }
  return node;
}

function relations(value: unknown): HTMLElement {
  const list = element("ul");
  const entries: readonly unknown[] = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const item = element("li");
    const target = record(entry);
    if (typeof target?.collection === "string" && typeof target.id === "string") {
      item.append(link(text(target.label ?? target.id), "collection", target.collection, target.id));
    } else {
      item.textContent = text(entry);
    }
    list.append(item);
  }
  return list;
}

function field(value: unknown, format?: Fields[string]): HTMLElement {
  if (typeof value === "string") return prose(value, format);
  if (format === "links" || format === "backlinks") return relations(value);
  if (format === "history" || format === "provenance") return factList(value);
  return record(value) || Array.isArray(value) ? element("pre", text(value)) : element("p", text(value));
}

function factList(value: unknown): HTMLElement {
  const list = element("ol");
  const entries: readonly unknown[] = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const item = element("li");
    const fact = record(entry);
    if (fact) {
      const properties = element("dl");
      for (const [key, property] of Object.entries(fact)) {
        properties.append(element("dt", key), element("dd", text(property)));
      }
      item.append(properties);
    } else {
      item.textContent = text(entry);
    }
    list.append(item);
  }
  return list;
}

function prose(value: string, format?: Fields[string]): HTMLElement {
  if (format === "markdown") return markdown(value);
  if (format === "mermaid") return diagram(value);
  return element("p", value);
}

export function details(value: unknown, fields?: Fields): HTMLElement {
  const entity = record(value);
  if (!entity) return field(value);
  const node = element("div");
  for (const [name, content] of Object.entries(entity)) {
    const section = element("section", undefined, "record-section");
    section.append(element("h2", name), field(content, fields?.[name]));
    node.append(section);
  }
  return node;
}
