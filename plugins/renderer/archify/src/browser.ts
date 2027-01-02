import { ARCHIFY_BRIDGE_CHANNEL, archifyBridgeScript } from "./activation-bridge.ts";
import { buildErdDocument } from "./document.ts";
import { archifyPreviewOperation, type ErdDocument } from "@madarch/contract-renderer";
import { isJsonValue } from "@madarch/contract-object";
import { jsonObject, type JsonObject, type JsonValue } from "@madarch/contract-ui";
import type { UiRenderOptions, UiSlots } from "@madarch/contract-ui";

const EMBED_STYLES = `<style>
  html, body { height: 100%; min-height: 0 !important; }
  body { margin: 0 !important; padding: 0 !important; }
  body > :not(.container), .container > :not(.diagram-container),
  .diagram-container > :not(svg) { display: none !important; }
  .container, .diagram-container { width: 100%; max-width: none !important; height: 100%; }
  .diagram-container { box-sizing: border-box; display: grid !important; place-items: center; }
  .diagram-container > svg { width: 100% !important; min-width: 0 !important; height: auto !important; max-height: 100vh; }
</style>`;

function randomToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseActivateMessage(
  data: JsonObject,
): { readonly type: "node" | "group" | "edge"; readonly id: string } | undefined {
  const { type, id } = data;
  if (typeof id !== "string" || !id.length || id.length > 240) return undefined;
  return type === "node" || type === "group" || type === "edge" ? { type, id } : undefined;
}

const POINTER_EVENTS = new Set(["pointerdown", "pointermove", "pointerup", "pointercancel", "pointerleave"]);
const POINTER_TYPES = new Set(["mouse", "touch", "pen"]);
const finite = (value: JsonValue | undefined): value is number => typeof value === "number" && Number.isFinite(value);

function wheelEvent(message: JsonObject, init: MouseEventInit): WheelEvent | undefined {
  const { dx, dy, unit, zoom } = message;
  if (!finite(dx) || !finite(dy)) return;
  return new WheelEvent("wheel", {
    ...init,
    deltaX: dx,
    deltaY: dy,
    deltaMode: unit === 1 || unit === 2 ? unit : 0,
    ctrlKey: zoom === true,
  });
}

function pointerEvent(gesture: string, message: JsonObject, init: MouseEventInit): PointerEvent | undefined {
  const { id, kind } = message;
  if (!POINTER_EVENTS.has(gesture) || !finite(id) || typeof kind !== "string" || !POINTER_TYPES.has(kind)) return;
  return new PointerEvent(gesture === "pointerleave" ? "pointercancel" : gesture, {
    ...init,
    pointerId: id,
    pointerType: kind,
  });
}

function gestureEvent(frame: HTMLIFrameElement, message: JsonObject): Event | undefined {
  const { gesture, x, y } = message;
  if (typeof gesture !== "string" || !finite(x) || !finite(y) || !frame.clientWidth) return;
  const rect = frame.getBoundingClientRect();
  const scale = rect.width / frame.clientWidth;
  const init = { bubbles: true, cancelable: true, clientX: rect.left + x * scale, clientY: rect.top + y * scale };
  return gesture === "wheel" ? wheelEvent(message, init) : pointerEvent(gesture, message, init);
}

function bridgePayload(event: MessageEvent<JsonValue>, token: string): JsonObject | undefined {
  const data = isJsonValue(event.data) ? jsonObject(event.data) : undefined;
  return data?.channel === ARCHIFY_BRIDGE_CHANNEL && data.token === token ? data : undefined;
}

function attachMessageBridge(
  frame: HTMLIFrameElement,
  token: string,
  onActivate: UiRenderOptions["onActivate"],
  signal: AbortSignal,
): void {
  const onMessage = (event: MessageEvent<JsonValue>) => {
    if (event.source !== frame.contentWindow) return;
    const data = bridgePayload(event, token);
    if (!data) return;
    const gesture = gestureEvent(frame, data);
    if (gesture) frame.dispatchEvent(gesture);
    const binding = parseActivateMessage(data);
    if (binding) onActivate?.(binding);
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

function renderFrame(host: HTMLElement, html: string, onActivate: UiRenderOptions["onActivate"], signal: AbortSignal) {
  const frame = document.createElement("iframe");
  frame.title = "Archify";
  frame.className =
    "block h-[var(--diagram-canvas-height,34vh)] min-h-[220px] w-full border-0 sm:h-[var(--diagram-canvas-height,52vh)]";
  const gestures = host.closest("[data-diagram-mode]") !== null;
  const sandboxScript = gestures || onActivate !== undefined;
  const nonce = randomToken();
  const token = randomToken();
  const policy = sandboxScript ? `script-src 'nonce-${nonce}';` : "";
  const script = sandboxScript
    ? `<script nonce="${nonce}" data-token="${token}" data-activate="${String(Boolean(onActivate))}" data-gestures="${String(gestures)}">${archifyBridgeScript}</script>`
    : "";
  frame.setAttribute("sandbox", sandboxScript ? "allow-scripts" : "");
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${policy} img-src data:; font-src data:">${EMBED_STYLES}${html}${script}`;
  if (sandboxScript) attachMessageBridge(frame, token, onActivate, signal);
  host.replaceChildren(frame);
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
  void archifyPreviewOperation
    .call({ invoke: (name, input) => invoke(name, input, signal) }, { source: previewSource(format, source) })
    .then(({ html }) => {
      if (signal.aborted) return;
      renderFrame(host, html, onActivate, signal);
    })
    .catch(() => {
      if (!signal.aborted) unavailable();
    });
  return host;
}) satisfies UiSlots["renderer"];
