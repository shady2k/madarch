import type { RenderInput } from "@madarch/contract-renderer";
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
    node.prepend(notice);
  }
}
export default ((format, source, _dispatch, options) => {
  const sequence = format === "mermaid-sequence" ? (JSON.parse(source) as RenderInput["sequence"]) : undefined;
  const node = Object.assign(document.createElement("div"), { className: "diagram diagram-mermaid-browser" });
  const code = sequence ? sequenceMermaid(sequence) : source;
  node.append(el("pre", code));
  const input = sequence ? { format: "mermaid" as const, sequence } : { format: "mermaid" as const, source };
  void drawDiagram(node, code, input, sequence ? options : undefined);
  return node;
}) satisfies UiSlots["renderer"];
