import type { RenderInput } from "@madarch/contract-renderer";
import { bindDiagram } from "./bindings.ts";
import { sequenceMermaid } from "./sequence.ts";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import type { UiRenderOptions, UiSlots } from "@madarch/contract-ui";
let diagramId = 0;
const VIEWBOX =
  /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*,\s*|\s+)[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*,\s*|\s+)([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*,\s*|\s+)([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*$/;
const INIT = { startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true } as const;
const el = (t: "pre" | "summary" | "p", c: string) => Object.assign(document.createElement(t), { textContent: c });
function applyNaturalSize(safe: DocumentFragment): void {
  const root = safe.querySelector("svg");
  const m = VIEWBOX.exec(root?.getAttribute("viewBox") ?? "");
  const [w, h] = m ? [Math.ceil(Number(m[1])), Math.ceil(Number(m[2]))] : [0, 0];
  if (!root || !(w > 0 && h > 0)) return;
  root.setAttribute("width", String(w));
  root.setAttribute("height", String(h));
  root.style.cssText += `;--diagram-nat-w:${String(w)}px;--diagram-nat-h:${String(h)}px;width:var(--diagram-svg-width, ${String(w)}px);max-width:var(--diagram-svg-max-width, 100%);max-height:var(--diagram-svg-max-height, none);height:auto`;
}
const BINDING = "[data-et][data-diagram-id]";

function diagramBinding(element: Element) {
  const type = element.getAttribute("data-et");
  const id = element.getAttribute("data-diagram-id");
  if (id === null || (type !== "participant" && type !== "message")) return undefined;
  return { type, id } as const;
}

function bindActivation(root: SVGSVGElement, onActivate: NonNullable<UiRenderOptions["onActivate"]>): void {
  const activate = (event: Event, keyboard: boolean) => {
    if (!(event.target instanceof Element)) return;
    const match = event.target.closest(BINDING);
    if (!match || !root.contains(match) || (keyboard && match !== event.target)) return;
    const binding = diagramBinding(match);
    if (!binding) return;
    if (keyboard) event.preventDefault();
    onActivate(binding);
  };
  root.addEventListener("click", (event) => {
    activate(event, false);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") activate(event, true);
  });
}

export function sanitizeDiagram(svg: string, options?: UiRenderOptions): DocumentFragment {
  const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
  applyNaturalSize(safe);
  for (const c of safe.querySelectorAll("[data-et][data-diagram-id][tabindex]")) c.setAttribute("role", "button");
  const root = safe.querySelector("svg");
  if (root && options?.onActivate) bindActivation(root, options.onActivate);
  return safe;
}
async function drawDiagram(
  node: HTMLElement,
  source: string,
  sequence?: RenderInput["sequence"],
  options?: UiRenderOptions,
): Promise<void> {
  try {
    if (diagramId === 0) mermaid.initialize({ ...INIT, maxTextSize: 30000 });
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = sanitizeDiagram(
      sequence ? bindDiagram(svg, { format: "mermaid", sequence }) : svg,
      sequence ? options : undefined,
    );
    const panel = document.createElement("details");
    panel.append(el("summary", "Diagram source"), el("pre", source));
    node.replaceChildren(safe, panel);
  } catch {
    node.prepend(el("p", "Diagram could not be rendered."));
  }
}
export default ((format, source, _dispatch, options) => {
  const sequence = format === "mermaid-sequence" ? (JSON.parse(source) as RenderInput["sequence"]) : undefined;
  const node = Object.assign(document.createElement("div"), { className: "diagram diagram-mermaid-browser" });
  const code = sequence ? sequenceMermaid(sequence) : source;
  node.append(el("pre", code));
  void drawDiagram(node, code, sequence, options);
  return node;
}) satisfies UiSlots["renderer"];
