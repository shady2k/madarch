import DOMPurify from "dompurify";
import mermaid from "mermaid";
import type { UiSlots } from "@madarch/contract-ui";

let diagramId = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  suppressErrorRendering: true,
  maxTextSize: 30000,
});

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  content?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function diagram(source: string): HTMLElement {
  const node = el("div", undefined, "diagram diagram-mermaid-browser");
  node.append(el("pre", source));
  void drawDiagram(node, source);
  return node;
}

async function drawDiagram(node: HTMLElement, source: string): Promise<void> {
  try {
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
    const sourcePanel = el("details");
    sourcePanel.append(el("summary", "Diagram source"), el("pre", source));
    node.replaceChildren(safe, sourcePanel);
  } catch {
    node.prepend(el("p", "Diagram could not be rendered."));
  }
}

const render: UiSlots["renderer"] = (_format, source) => diagram(source);

export default render;
