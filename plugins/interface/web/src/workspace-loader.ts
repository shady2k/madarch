import type { UiContribution } from "@madarch/contract-ui";
import { contributionKey } from "./prebuilt-assets.ts";

export interface UiUpdateEvent {
  readonly revision: number;
  readonly changed: readonly UiContribution[];
  readonly removed: readonly { readonly slot: UiContribution["slot"]; readonly id: string }[];
  readonly themeUrl?: string;
}

interface UiEventsSource {
  readonly revision: () => number;
  readonly subscribe: (listener: (event: UiUpdateEvent) => void) => () => void;
}

const removedId = (item: UiContribution): string =>
  item.componentId ?? item.pageId ?? item.themeId ?? (item.formats ?? []).join(",");

function collectChanged(prev: ReadonlyMap<string, UiContribution>, nextMap: ReadonlyMap<string, UiContribution>) {
  const changed: UiContribution[] = [];
  let themeUrl: string | undefined;
  for (const [key, item] of nextMap) {
    if (prev.get(key)?.url === item.url) continue;
    if (item.slot === "theme") themeUrl = item.url;
    else changed.push(item);
  }
  return { changed, themeUrl };
}

function diffSnapshot(prev: ReadonlyMap<string, UiContribution>, next: readonly UiContribution[], rev: number) {
  const nextMap = new Map(next.map((item) => [contributionKey(item), item]));
  const { changed, themeUrl } = collectChanged(prev, nextMap);
  const removed = [...prev.entries()]
    .filter(([key]) => !nextMap.has(key))
    .map(([, item]) => ({ slot: item.slot, id: removedId(item) }));
  return changed.length || removed.length || themeUrl
    ? { revision: rev, changed, removed, ...(themeUrl ? { themeUrl } : {}) }
    : undefined;
}

function runSafe(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore transient slot errors */
  }
}

function createWatchTimer(tick: () => void, watchMs: number) {
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    start: () => {
      if (watchMs > 0 && !timer) (timer = setInterval(tick, watchMs)).unref();
    },
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    },
  };
}

export function createUiEventHub(listRaw: () => UiContribution[], watchMs: number) {
  let snapshot: Map<string, UiContribution> | undefined;
  let rev = 0;
  const listeners = new Set<(event: UiUpdateEvent) => void>();
  const sync = (current: readonly UiContribution[]): UiUpdateEvent | undefined => {
    const nextMap = new Map(current.map((item) => [contributionKey(item), item]));
    if (!snapshot) return ((snapshot = nextMap), undefined);
    const event = diffSnapshot(snapshot, current, rev + 1);
    if (!event) return undefined;
    rev = event.revision;
    snapshot = nextMap;
    for (const listener of listeners) listener(event);
    return event;
  };
  const poll = () => {
    runSafe(() => {
      sync(listRaw());
    });
  };
  const watch = createWatchTimer(poll, watchMs);
  const subscribe = (listener: (event: UiUpdateEvent) => void): (() => void) => {
    if (!snapshot) poll();
    listeners.add(listener);
    watch.start();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) watch.stop();
    };
  };
  return {
    sync,
    check: () => sync(listRaw()),
    revision: () => rev,
    subscribe,
    close: () => {
      watch.stop();
      listeners.clear();
    },
  };
}

function sendSse(c: ReadableStreamDefaultController<Uint8Array>, enc: TextEncoder, ev: string, data: unknown): boolean {
  try {
    c.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
    return true;
  } catch {
    return false;
  }
}

export function createUiEventsResponse(
  request: Request,
  ui: UiEventsSource,
  baseHeaders: Readonly<Record<string, string>>,
): Response {
  let unsubscribe: (() => void) | undefined;
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      sendSse(controller, enc, "ready", { revision: ui.revision() });
      unsubscribe = ui.subscribe((u) => {
        if (!sendSse(controller, enc, "ui-update", u)) unsubscribe?.();
      });
      request.signal.addEventListener(
        "abort",
        () => {
          unsubscribe?.();
          runSafe(() => {
            controller.close();
          });
        },
        { once: true },
      );
    },
    cancel: () => {
      unsubscribe?.();
    },
  });
  return new Response(stream, {
    headers: {
      ...baseHeaders,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
    },
  });
}

function hotReloadRuntime(): readonly string[] {
  return [
    `const itemKey = (it) => it.slot === "component" ? "c:" + it.componentId : it.slot === "page" ? "p:" + it.pageId : "r:" + (it.formats || []).join(",");`,
    `const swapCss = (url) => { const cur = document.querySelector('link[rel="stylesheet"][href^="/web.css"]'); if (!cur || cur.getAttribute("href") === url) return; const next = document.createElement("link"); next.rel = "stylesheet"; next.href = url; next.onload = () => cur.remove(); next.onerror = () => { next.remove(); console.error("[madarch:hot-reload] Theme CSS failed:", url); }; cur.after(next); };`,
    `const attachLiveReload = (handle, loaded) => { if (!handle || typeof handle.applyUpdate !== "function" || typeof EventSource !== "function") return; const urls = new Map(loaded.map((it) => [itemKey(it), it.url])); new EventSource("/api/ui/events").addEventListener("ui-update", (ev) => { let data; try { data = JSON.parse(ev.data); } catch (err) { console.error("[madarch:hot-reload] Bad event:", err); return; } if (data && typeof data.themeUrl === "string") swapCss(data.themeUrl); const changed = Array.isArray(data?.changed) ? data.changed.filter((it) => urls.get(itemKey(it)) !== it.url) : []; if (!changed.length) return; Promise.all(changed.map(loadItem)).then((res) => { const ok = []; for (const r of res) { if (r.ok) { urls.set(itemKey(r.item), r.item.url); ok.push(r.item); } else console.error("[madarch:hot-reload] Module reload failed, keeping previous:", r.item.url, r.err); } if (ok.length) handle.applyUpdate(ok); }); }); };`,
  ];
}

export function workspaceLoaderScript(
  items: readonly unknown[],
  rootComponentId?: string,
  localization = false,
): string {
  return [
    `import { boot } from "/web.js";`,
    localization ? `import { bootLocalization } from "/localization.js";` : "",
    localization
      ? `await bootLocalization(await fetch("/api/locales").then((r) => r.ok ? r.json() : {}).catch(() => ({})));`
      : "",
    `const items = ${JSON.stringify(items)}; const rootId = ${JSON.stringify(rootComponentId ?? null)};`,
    `const lazyLoader = (url) => { let attempt = 0; return () => { const suffix = attempt === 0 ? "" : (url.includes("?") ? "&" : "?") + "retry=" + String(attempt); attempt += 1; return import(url + suffix).then((mod) => mod.default); }; };`,
    `const loadItem = (item) => item.slot === "renderer" ? Promise.resolve({ ok: true, item: { ...item, load: lazyLoader(item.url) } }) : import(item.url).then((mod) => ({ ok: true, item: { ...item, render: mod.default } }), (err) => ({ ok: false, item, err }));`,
    ...hotReloadRuntime(),
    `Promise.all(items.map(loadItem)).then((res) => { const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId); if (rootFail) { boot([], rootId, rootFail.err instanceof Error ? rootFail.err.message : "Root UI module failed to load"); return; } const loaded = res.filter((r) => r.ok).map((r) => r.item); attachLiveReload(boot(loaded, rootId), loaded); }, (err) => { boot([], rootId, err instanceof Error ? err.message : "Workspace load failed"); });`,
  ].join("\n");
}
