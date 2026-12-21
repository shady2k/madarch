import type { RenderInput } from "@madarch/contract-renderer";
import { bindDiagram } from "./bindings.ts";
import { sequenceMermaid } from "./sequence.ts";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import type { UiSlots } from "@madarch/contract-ui";
let diagramId = 0;
const VIEWBOX = /^\s*-?\d+(?:\.\d+)?[\s,]+-?\d+(?:\.\d+)?[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)\s*$/;
const INIT = { startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true } as const;
mermaid.initialize({ ...INIT, maxTextSize: 30000 });
const el = (t: "pre" | "summary" | "p", c: string) => Object.assign(document.createElement(t), { textContent: c });
function applyNaturalSize(safe: DocumentFragment): void {
  const root = safe.querySelector("svg");
  const m = VIEWBOX.exec(root?.getAttribute("viewBox") ?? "");
  const [w, h] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (!root || !(w > 0 && h > 0)) return;
  root.setAttribute("width", String(Math.ceil(w)));
  root.setAttribute("height", String(Math.ceil(h)));
  root.style.setProperty("max-width", "var(--diagram-svg-max-width, none)");
  root.style.setProperty("height", "auto");
}
export function sanitizeDiagram(svg: string): DocumentFragment {
  const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
  applyNaturalSize(safe);
  for (const c of safe.querySelectorAll("[data-et][data-diagram-id][tabindex]")) c.setAttribute("role", "button");
  return safe;
}
async function drawDiagram(node: HTMLElement, source: string, sequence?: RenderInput["sequence"]): Promise<void> {
  try {
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = sanitizeDiagram(sequence ? bindDiagram(svg, { format: "mermaid", sequence }) : svg);
    const panel = document.createElement("details");
    panel.append(el("summary", "Diagram source"), el("pre", source));
    node.replaceChildren(safe, panel);
  } catch {
    node.prepend(el("p", "Diagram could not be rendered."));
  }
}
export default ((format, source) => {
  const sequence = format === "mermaid-sequence" ? (JSON.parse(source) as RenderInput["sequence"]) : undefined;
  const node = Object.assign(document.createElement("div"), { className: "diagram diagram-mermaid-browser" });
  const code = sequence ? sequenceMermaid(sequence) : source;
  node.append(el("pre", code));
  void drawDiagram(node, code, sequence);
  return node;
}) satisfies UiSlots["renderer"];
