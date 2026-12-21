import type { RenderInput } from "@madarch/contract-renderer";
import { bindDiagram } from "./bindings.ts";
import { sequenceMermaid } from "./sequence.ts";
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
function label(tag: "pre" | "summary" | "p", source: string): HTMLElement {
  return Object.assign(document.createElement(tag), { textContent: source });
}
export function sanitizeDiagram(svg: string): DocumentFragment {
  const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
  for (const control of safe.querySelectorAll("[data-et][data-diagram-id][tabindex]"))
    control.setAttribute("role", "button");
  return safe;
}
async function drawDiagram(node: HTMLElement, source: string, sequence?: RenderInput["sequence"]): Promise<void> {
  try {
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = sanitizeDiagram(sequence ? bindDiagram(svg, { format: "mermaid", sequence }) : svg);
    const sourcePanel = document.createElement("details");
    sourcePanel.append(label("summary", "Diagram source"), label("pre", source));
    node.replaceChildren(safe, sourcePanel);
  } catch {
    node.prepend(label("p", "Diagram could not be rendered."));
  }
}
const render: UiSlots["renderer"] = (format, source) => {
  const sequence =
    format === "mermaid-sequence" ? (JSON.parse(source) as NonNullable<RenderInput["sequence"]>) : undefined;
  const node = Object.assign(document.createElement("div"), { className: "diagram diagram-mermaid-browser" });
  const code = sequence ? sequenceMermaid(sequence) : source;
  node.append(label("pre", code));
  void drawDiagram(node, code, sequence);
  return node;
};
export default render;
