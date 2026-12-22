import type { UiContribution } from "@madarch/contract-ui";
import { diffSnapshot, type UiUpdateEvent } from "./build-prebuilt.ts";
import { contributionKey } from "./prebuilt-assets.ts";
import { createSseResponse, runSafe, type UiEventsSource } from "./ui-sse.ts";

function createPoller(onTick: () => void, watchMs: number, refresh?: () => Promise<void>) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  const poll = () => {
    if (polling) return;
    polling = true;
    let task: Promise<void>;
    try {
      task = Promise.resolve(refresh?.());
    } catch {
      polling = false;
      return;
    }
    void task
      .then(() => {
        runSafe(onTick);
      })
      .catch(() => undefined)
      .finally(() => (polling = false));
  };
  return {
    poll,
    start: () => {
      if (watchMs > 0 && !timer) (timer = setInterval(poll, watchMs)).unref();
    },
    stop: () => {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
    },
  };
}

function toReadyEvent(rev: number, items: readonly UiContribution[]): UiUpdateEvent {
  const theme = items.find((i) => i.slot === "theme");
  const changed = items.filter((i) => i.slot !== "theme");
  return { revision: rev, changed, removed: [], ...(theme ? { themeUrl: theme.url } : {}) };
}
function createSyncer(listeners: ReadonlySet<(e: UiUpdateEvent) => void>) {
  let snapshot: Map<string, UiContribution> | undefined;
  let rev = 0;
  return {
    rev: () => rev,
    items: () => [...(snapshot?.values() ?? [])],
    ensure: () => {
      snapshot ??= new Map();
    },
    sync: (current: readonly UiContribution[]): UiUpdateEvent | undefined => {
      const nextMap = new Map(current.map((item) => [contributionKey(item), item]));
      if (!snapshot) return ((snapshot = nextMap), undefined);
      const event = diffSnapshot(snapshot, current, rev + 1);
      if (!event) return undefined;
      rev = event.revision;
      snapshot = nextMap;
      for (const listener of listeners) listener(event);
      return event;
    },
  };
}

export function createUiEventHub(
  listRaw: () => UiContribution[],
  watchMs: number,
  refresh?: () => Promise<void>,
  prepare?: () => Promise<readonly UiContribution[]>,
) {
  const listeners = new Set<(event: UiUpdateEvent) => void>();
  const state = createSyncer(listeners);
  const ticker = createPoller(() => void state.sync(listRaw()), watchMs, refresh);
  return {
    sync: state.sync,
    ...(prepare ? { prepare } : {}),
    check: async () => (await refresh?.(), state.sync(listRaw())),
    revision: state.rev,
    readyEvent: (items?: readonly UiContribution[] | null) => {
      if (items === null) state.ensure();
      else runSafe(() => void state.sync(items ?? listRaw()));
      return toReadyEvent(state.rev(), state.items());
    },
    subscribe: (listener: (event: UiUpdateEvent) => void): (() => void) => {
      listeners.add(listener);
      ticker.start();
      ticker.poll();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) ticker.stop();
      };
    },
    close: () => {
      ticker.stop();
      listeners.clear();
    },
  };
}

export function createUiEventsResponse(
  request: Request,
  ui: UiEventsSource,
  baseHeaders: Readonly<Record<string, string>>,
  server?: { timeout(request: Request, seconds: number): void },
): Response {
  // Keep the HTTP idle timeout for everything except this event stream.
  server?.timeout(request, 0);
  return createSseResponse(request, ui, baseHeaders);
}

const HOT_RELOAD_LINES = [
  `const itemKey = (it) => it.slot === "component" ? "c:" + it.componentId : it.slot === "page" ? "p:" + it.pageId : "r:" + (it.formats || []).join(",");`,
  `const swapCss = (url) => { const cur = document.querySelector('link[rel="stylesheet"][href^="/web.css"]'); if (!cur || cur.getAttribute("href") === url) return; const next = document.createElement("link"); next.rel = "stylesheet"; next.href = url; next.onload = () => cur.remove(); next.onerror = () => { next.remove(); console.error("[madarch:hot-reload] Theme CSS failed:", url); }; cur.after(next); };`,
  `const attachLiveReload = (handle, loaded) => { if (!handle || typeof handle.applyUpdate !== "function" || typeof EventSource !== "function") return; const applied = new Map(loaded.map((it) => [itemKey(it), it.url])); const pending = new Map(loaded.map((it) => [itemKey(it), { seq: 0, url: it.url }])); let seq = 0; const onEvent = (ev) => { let data; try { data = JSON.parse(ev.data); } catch (err) { console.error("[madarch:hot-reload] Bad event:", err); return; } if (data && typeof data.themeUrl === "string") swapCss(data.themeUrl); const batch = []; for (const it of Array.isArray(data?.changed) ? data.changed : []) { const k = itemKey(it); if (pending.get(k)?.url === it.url) continue; const id = ++seq; pending.set(k, { seq: id, url: it.url }); batch.push({ it, k, id }); } if (!batch.length) return; Promise.all(batch.map(({ it, k, id }) => loadItem(it).then((r) => ({ ...r, k, id })))).then((res) => { const ok = []; for (const r of res) { if (pending.get(r.k)?.seq !== r.id) continue; if (r.ok) { applied.set(r.k, r.item.url); ok.push(r.item); } else { pending.set(r.k, { seq: r.id, url: applied.get(r.k) }); console.error("[madarch:hot-reload] Module reload failed, keeping previous:", r.item.url, r.err); } } if (ok.length) handle.applyUpdate(ok); }); }; const es = new EventSource("/api/ui/events"); es.addEventListener("ready", onEvent); es.addEventListener("ui-update", onEvent); };`,
];

function bootBuildShaArg(raw: string | undefined): string {
  const trimmed = raw?.trim();
  const sha = trimmed && /^[0-9a-f]{7,40}$/i.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
  return sha ? `, undefined, ${JSON.stringify(sha)}` : "";
}

export function workspaceLoaderScript(
  items: readonly unknown[],
  rootComponentId?: string,
  localization = false,
  buildSha?: string,
): string {
  const bootExtra = bootBuildShaArg(buildSha);
  return [
    `import { boot } from "/web.js";`,
    localization ? `import { bootLocalization } from "/localization.js";` : "",
    localization
      ? `await bootLocalization(await fetch("/api/locales").then((r) => r.ok ? r.json() : {}).catch(() => ({})));`
      : "",
    `const items = ${JSON.stringify(items)};`,
    `const rootId = ${JSON.stringify(rootComponentId ?? null)};`,
    `const lazyLoader = (url) => { let attempt = 0; return () => { const suffix = attempt === 0 ? "" : (url.includes("?") ? "&" : "?") + "retry=" + String(attempt); attempt += 1; return import(url + suffix).then((mod) => mod.default); }; };`,
    `const badExport = (it, mod) => it.slot === "component" ? typeof mod.default !== "function" : mod.default !== undefined && typeof mod.default !== "function";`,
    `const loadItem = (item) => item.slot === "renderer" ? Promise.resolve({ ok: true, item: { ...item, load: lazyLoader(item.url) } }) : import(item.url).then((mod) => badExport(item, mod) ? { ok: false, item, err: new Error("Invalid UI module export") } : { ok: true, item: { ...item, render: mod.default } }, (err) => ({ ok: false, item, err }));`,
    ...HOT_RELOAD_LINES,
    `Promise.all(items.map(loadItem)).then((res) => { const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId); if (rootFail) { const msg = rootFail.err instanceof Error ? rootFail.err.message : "Root UI module failed to load"; boot([], rootId, msg); return; } const loaded = res.filter((r) => r.ok).map((r) => r.item); attachLiveReload(boot(loaded, rootId${bootExtra}), loaded); }, (err) => { boot([], rootId, err instanceof Error ? err.message : "Workspace load failed"); });`,
  ].join("\n");
}
