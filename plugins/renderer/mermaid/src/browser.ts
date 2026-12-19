import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { element, type UiSlots } from "@madarch/contract-ui";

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

const render: UiSlots["renderer.v1"] = (_format, source) => diagram(source);

export default render;
