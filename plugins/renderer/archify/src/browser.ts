import { buildErdDocument } from "./document.ts";
import type { ErdDocument } from "@madarch/contract-renderer";
import type { UiRenderOptions, UiSlots } from "@madarch/contract-ui";

const EMBED_STYLES = `<style>
  html, body { height: 100%; min-height: 0 !important; }
  body { margin: 0 !important; padding: 0 !important; }
  body > :not(.container), .container > :not(.diagram-container),
  .diagram-container > :not(svg) { display: none !important; }
  .container, .diagram-container { width: 100%; max-width: none !important; height: 100%; }
  .diagram-container { box-sizing: border-box; display: grid !important; place-items: center; }
  .diagram-container > svg { width: 100% !important; min-width: 0 !important; height: auto !important; }
</style>`;

const BRIDGE_CHANNEL = "madarch-archify-activate";

function buildBridgeScript(nonce: string, token: string): string {
  const safeToken = JSON.stringify(token);
  const safeChannel = JSON.stringify(BRIDGE_CHANNEL);
  return `<script nonce="${nonce}">(() => {
  const channel = ${safeChannel};
  const token = ${safeToken};
  const post = (type, id) => {
    if (typeof id !== "string" || !id || id.length > 240) return;
    parent.postMessage({ channel, token, type, id }, "*");
  };
  const bind = (el, type, id) => {
    if (!id) return;
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    el.setAttribute("role", "button");
    el.style.cursor = "pointer";
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      post(type, id);
    });
    el.addEventListener("keydown", (event) => {
      if (event.target !== el || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      event.stopPropagation();
      post(type, id);
    });
  };
  for (const node of document.querySelectorAll("[data-node-id]")) {
    const id = node.getAttribute("data-node-id");
    if (id) bind(node, id.startsWith("g_") ? "group" : "node", id);
  }
  for (const edge of document.querySelectorAll("g[data-edge-from]")) {
    const from = edge.getAttribute("data-edge-from") || "";
    const to = edge.getAttribute("data-edge-to") || "";
    const id = edge.getAttribute("data-edge-id") || (from && to ? from + "->" + to : "");
    if (id) bind(edge, "edge", id);
  }
})();</script>`;
}

function randomToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const VALID_ACTIVATE_TYPES = new Set(["node", "group", "edge"]);

const isValidActivateId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 240;

function parseActivateMessage(
  raw: unknown,
  token: string,
): { readonly type: "node" | "group" | "edge"; readonly id: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { channel, token: got, type, id } = raw as Record<string, unknown>;
  if (channel !== BRIDGE_CHANNEL || got !== token) return undefined;
  if (!isValidActivateId(id) || !VALID_ACTIVATE_TYPES.has(String(type))) return undefined;
  return { type: type as "node" | "group" | "edge", id };
}

function attachMessageBridge(
  frame: HTMLIFrameElement,
  token: string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
  signal: AbortSignal,
): void {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const binding = parseActivateMessage(event.data, token);
    if (binding) onActivate(binding);
  };
  window.addEventListener("message", onMessage);
  signal.addEventListener(
    "abort",
    () => {
      window.removeEventListener("message", onMessage);
    },
    { once: true },
  );
}

function previewSource(format: string, source: string): string {
  return format === "archify-erd"
    ? JSON.stringify(buildErdDocument(JSON.parse(source) as ErdDocument, document.documentElement.lang))
    : source;
}

export default ((format, source, _dispatch, options) => {
  const host = document.createElement("div");
  const ru = document.documentElement.lang.startsWith("ru");
  const unavailable = () => {
    host.textContent = ru ? "Не удалось построить диаграмму" : "Diagram could not be rendered";
  };
  if (!options?.invoke || !options.signal) {
    unavailable();
    return host;
  }
  const { invoke, signal, onActivate } = options;
  void invoke("archify.preview", { source: previewSource(format, source) }, signal)
    .then((result) => {
      if (signal.aborted) return;
      const html = (result as { html?: unknown } | null)?.html;
      if (typeof html !== "string") {
        unavailable();
        return;
      }
      const frame = document.createElement("iframe");
      frame.title = "Archify";
      frame.className = "block h-[34vh] min-h-[220px] w-full border-0 sm:h-[52vh]";
      if (onActivate) {
        const nonce = randomToken();
        const token = randomToken();
        frame.setAttribute("sandbox", "allow-scripts");
        frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:; font-src data:">${EMBED_STYLES}${html}${buildBridgeScript(nonce, token)}`;
        attachMessageBridge(frame, token, onActivate, signal);
      } else {
        frame.setAttribute("sandbox", "");
        frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">${EMBED_STYLES}${html}`;
      }
      host.replaceChildren(frame);
    })
    .catch(() => {
      if (!signal.aborted) unavailable();
    });
  return host;
}) satisfies UiSlots["renderer"];
