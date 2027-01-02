import type { RenderInput } from "@madarch/contract-renderer";
import { erdMermaid } from "./erd.ts";
import { bindDiagram } from "./bindings.ts";
import { sequenceMermaid } from "./sequence.ts";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import type { UiRenderOptions, UiSlots } from "@madarch/contract-ui";
import { t } from "./messages.ts";
let diagramId = 0;
let initializedTheme: string | undefined;
const VIEWBOX =
  /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*,\s*|\s+)[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*,\s*|\s+)([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*,\s*|\s+)([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*$/;
const INIT = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  suppressErrorRendering: true,
  flowchart: { wrappingWidth: 280 },
  er: { minEntityWidth: 140, fontSize: 13 },
  themeVariables: { fontSize: "14px" },
} as const;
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
function extractGraphId(rawId: string, svgId: string): string {
  const id = svgId && rawId.startsWith(`${svgId}-`) ? rawId.slice(svgId.length + 1) : rawId;
  const match = /^(?:flowchart|state|class|entity)-(.+)-\d+$/.exec(id);
  return match?.[1] ?? id;
}

function bindInteractiveSvgElement(
  el: SVGElement,
  type: "node" | "group" | "edge",
  id: string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
  el.setAttribute("role", "button");
  el.setAttribute("data-diagram-id", id);
  el.setAttribute("data-et", type);
  el.style.cursor = "pointer";
  const activate = (event: Event) => {
    event.stopPropagation();
    onActivate({ type, id });
  };
  el.onclick = activate;
  el.onkeydown = (event) => {
    if (event.target !== el || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    onActivate({ type, id });
  };
}

function bindGraphNodes(
  safe: DocumentFragment,
  svgId: string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  for (const node of safe.querySelectorAll<SVGElement>("g.node[id]")) {
    const rawId = node.getAttribute("id");
    if (rawId)
      bindInteractiveSvgElement(
        node,
        "node",
        node.getAttribute("data-diagram-id") ?? extractGraphId(rawId, svgId),
        onActivate,
      );
  }
}

function bindGraphElements(safe: DocumentFragment, onActivate: NonNullable<UiRenderOptions["onActivate"]>): void {
  const svgId = safe.querySelector("svg")?.id ?? "";
  bindGraphNodes(safe, svgId, onActivate);
  for (const cluster of safe.querySelectorAll<SVGElement>("g.cluster[id]")) {
    const rawId = cluster.getAttribute("id");
    if (rawId) bindInteractiveSvgElement(cluster, "group", extractGraphId(rawId, svgId), onActivate);
  }
  bindGraphEdges(safe, onActivate);
}

function bindGraphEdges(safe: DocumentFragment, onActivate: NonNullable<UiRenderOptions["onActivate"]>): void {
  for (const edge of safe.querySelectorAll<SVGElement>("g.edgePath[id], g.edgeLabel[data-id], path[data-id]")) {
    const rawId = edge.getAttribute("data-id") ?? edge.getAttribute("id");
    if (rawId) bindInteractiveSvgElement(edge, "edge", rawId, onActivate);
  }
}

export function sanitizeDiagram(svg: string, options?: UiRenderOptions): DocumentFragment {
  const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true });
  applyNaturalSize(safe);
  for (const control of safe.querySelectorAll<SVGElement>("[data-et][data-diagram-id]")) {
    const focusable = control.hasAttribute("tabindex");
    if (focusable) control.setAttribute("role", "button");
    const onActivate = options?.onActivate;
    if (!onActivate) continue;
    const activate = () => {
      const type = control.getAttribute("data-et");
      const id = control.getAttribute("data-diagram-id");
      if (id === null || (type !== "participant" && type !== "message")) return;
      onActivate({ type, id });
    };
    control.onclick = activate;
    control.onkeydown = (event) => {
      if (event.target !== control || !focusable || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      activate();
    };
  }
  if (options?.onActivate) bindGraphElements(safe, options.onActivate);
  return safe;
}
async function drawDiagram(
  node: HTMLElement,
  source: string,
  input: RenderInput,
  options?: UiRenderOptions,
): Promise<void> {
  try {
    const theme =
      typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "default";
    if (initializedTheme !== theme) {
      mermaid.initialize({ ...INIT, theme, maxTextSize: 30000 });
      initializedTheme = theme;
    }
    const { svg } = await mermaid.render(`madarch-diagram-${String(++diagramId)}`, source);
    const safe = sanitizeDiagram(bindDiagram(svg, input), options);
    const panel = document.createElement("details");
    panel.append(el("summary", t("diagram-source")), el("pre", source));
    node.replaceChildren(safe, panel);
  } catch (error) {
    const notice = el("p", t("render-error"));
    notice.setAttribute("data-diagram-error", "1");
    const detail = error instanceof Error ? error.message.trim() : "";
    if (detail) notice.setAttribute("data-diagram-error-detail", detail.slice(0, 240));
    node.replaceChildren(notice, el("pre", source));
  }
}
export default ((format, source, _dispatch, options) => {
  const sequence = format === "mermaid-sequence" ? (JSON.parse(source) as RenderInput["sequence"]) : undefined;
  const node = Object.assign(document.createElement("div"), { className: "diagram diagram-mermaid-browser" });
  const erd = format === "mermaid-erd" ? (JSON.parse(source) as RenderInput["erd"]) : undefined;
  const code = sequence ? sequenceMermaid(sequence) : erd ? erdMermaid(erd) : source;
  const loading = el("p", t("loading"));
  loading.className = "diagram-loading";
  loading.setAttribute("data-diagram-loading", "1");
  node.append(loading);
  const input = sequence
    ? { format: "mermaid" as const, sequence }
    : erd
      ? { format: "mermaid" as const, erd }
      : { format: "mermaid" as const, source };
  void drawDiagram(node, code, input, options);
  return node;
}) satisfies UiSlots["renderer"];
