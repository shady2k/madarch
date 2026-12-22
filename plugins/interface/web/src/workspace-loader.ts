import { HOT_RELOAD_LINES, UI_HOST_PROTOCOL, UI_HOST_RELOAD_MODULE } from "./live-reload-script.ts";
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
  subscribeAccess?: (listener: () => void) => () => void,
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
      const release = subscribeAccess?.(() => {
        listener({ revision: state.rev(), changed: [], removed: [], invalidateAccess: true });
        ticker.poll();
      });
      ticker.start();
      ticker.poll();
      return () => {
        release?.();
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
  const protocol = new URL(request.url).searchParams.get("host");
  if (request.headers.get("accept") === "text/event-stream" && protocol !== UI_HOST_PROTOCOL) {
    // Older loaders already import changed components. A reload module lets them re-bootstrap before any slot changes.
    const changed = [{ slot: "component", componentId: "workspace.reload", url: UI_HOST_RELOAD_MODULE }];
    const frame = JSON.stringify({ revision: 0, changed, removed: [] });
    return new Response(`event: ui-update\ndata: ${frame}\n\n`, {
      headers: { ...baseHeaders, "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  }
  return createSseResponse(request, ui, baseHeaders);
}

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
    localization ? `import { startLocalization } from "@madarch/contract-localization";` : "",
    localization
      ? `await startLocalization(await fetch("/api/locales").then((r) => r.ok ? r.json() : {}).catch(() => ({}))).catch(() => undefined);`
      : "",
    `const items = ${JSON.stringify(items)};`,
    `const rootId = ${JSON.stringify(rootComponentId ?? null)};`,
    `const lazyLoader = (url) => { let attempt = 0; return () => { const suffix = attempt === 0 ? "" : (url.includes("?") ? "&" : "?") + "retry=" + String(attempt); attempt += 1; return import(url + suffix).then((mod) => mod.default); }; };`,
    `const badExport = (it, mod) => it.slot === "component" ? typeof mod.default !== "function" : mod.default !== undefined && typeof mod.default !== "function";`,
    `const loadItem = async (item) => {
      try {
        if (item.slot === "object-extension") return { ok: true, source: item, item };
        if (item.slot === "renderer") return { ok: true, source: item, item: { slot: "renderer", declaration: item, handler: { load: lazyLoader(item.url) } } };
        const mod = await import(item.url);
        if (badExport(item, mod)) throw new Error("Invalid UI module export");
        return { ok: true, source: item, item: { ...item, render: mod.default } };
      } catch (err) { return { ok: false, source: item, item, err }; }
    };`,
    ...HOT_RELOAD_LINES,
    `Promise.all(items.map(loadItem)).then((res) => { const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId); if (rootFail) { const msg = rootFail.err instanceof Error ? rootFail.err.message : "Root UI module failed to load"; boot([], rootId, msg); return; } const loaded = res.filter((r) => r.ok); attachLiveReload(boot(loaded.map((r) => r.item), rootId${bootExtra}), loaded.map((r) => r.source)); }, (err) => { boot([], rootId, err instanceof Error ? err.message : "Workspace load failed"); });`,
  ].join("\n");
}
