import { HOT_RELOAD_LINES, UI_HOST_PROTOCOL } from "./live-reload-script.ts";
import type { UiContribution } from "@madarch/contract-ui";
import { diffSnapshot, type UiUpdateEvent } from "./build-prebuilt.ts";
import { contributionKey } from "./prebuilt-assets.ts";
import { createSseResponse, runSafe, type UiEventsSource } from "./ui-sse.ts";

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

// Only source-mode bundle files are checked for edits. Never scan the slot registry on this timer.
function watchDevelopmentBundles(refresh: () => Promise<boolean>, changed: () => void): () => void {
  let active = true;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(() => {
      void refresh()
        .then((updated) => {
          if (active && updated) runSafe(changed);
        })
        .catch(() => undefined)
        .finally(() => {
          if (active) schedule();
        });
    }, 250).unref();
  };
  schedule();
  return () => {
    active = false;
    clearTimeout(timer);
  };
}

type Subscribe = (listener: () => void) => () => void;

function createSubscriptions(
  listeners: Set<(event: UiUpdateEvent) => void>,
  connect: () => readonly ((() => void) | undefined)[],
) {
  let releases: ReturnType<typeof connect> | undefined;
  const disconnect = () => {
    for (const release of releases ?? []) release?.();
    releases = undefined;
  };
  return {
    subscribe: (listener: (event: UiUpdateEvent) => void): (() => void) => {
      listeners.add(listener);
      releases ??= connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
      };
    },
    close: () => {
      disconnect();
      listeners.clear();
    },
  };
}

function syncLatest(
  prepare: () => Promise<readonly UiContribution[]>,
  sync: (items: readonly UiContribution[]) => void,
) {
  let change = 0;
  return () => {
    const version = ++change;
    void prepare()
      .then((items) => {
        if (version === change) sync(items);
      })
      .catch(() => undefined);
  };
}

export function createUiEventHub(
  listRaw: () => UiContribution[],
  refresh: () => Promise<boolean>,
  prepare: () => Promise<readonly UiContribution[]>,
  subscribeAccess?: Subscribe,
  subscribePlugins?: Subscribe,
  refreshBundles?: () => Promise<boolean>,
) {
  const listeners = new Set<(event: UiUpdateEvent) => void>();
  const state = createSyncer(listeners);
  const check = async () => (await refresh(), state.sync(listRaw()));
  const pluginsChanged = syncLatest(prepare, state.sync);
  const accessChanged = () => {
    const event = { revision: state.rev(), changed: [], removed: [], invalidateAccess: true };
    for (const listener of listeners) listener(event);
    pluginsChanged();
  };
  const connect = () => [
    subscribeAccess?.(accessChanged),
    subscribePlugins?.(pluginsChanged),
    refreshBundles &&
      watchDevelopmentBundles(refreshBundles, () => {
        state.sync(listRaw());
      }),
  ];
  const subscriptions = createSubscriptions(listeners, connect);
  return {
    sync: state.sync,
    prepare,
    check,
    readyEvent: (items?: readonly UiContribution[] | null) => {
      if (items === null) state.ensure();
      else runSafe(() => void state.sync(items ?? listRaw()));
      return toReadyEvent(state.rev(), state.items());
    },
    ...subscriptions,
  };
}

export function createUiEventsResponse(
  request: Request,
  ui: UiEventsSource,
  baseHeaders: Readonly<Record<string, string>>,
  server?: { timeout(request: Request, seconds: number): void },
  domain?: Parameters<typeof createSseResponse>[4],
): Response {
  // Keep the HTTP idle timeout for everything except this event stream.
  server?.timeout(request, 0);
  const protocol = new URL(request.url).searchParams.get("host");
  const legacy = request.headers.get("accept") === "text/event-stream" && protocol !== UI_HOST_PROTOCOL;
  return createSseResponse(request, ui, baseHeaders, legacy, domain);
}

function bootBuildShaArg(raw: string | undefined): string {
  const trimmed = raw?.trim();
  const sha = trimmed && /^[0-9a-f]{7,40}$/i.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
  return sha ? `, undefined, ${JSON.stringify(sha)}` : "";
}

const BUILD_URL_LINES = [
  `const build = new URL(import.meta.url).searchParams.get("build");`,
  `const buildUrl = (path) => { if (!build) return path; const url = new URL(path, location.origin); url.searchParams.set("build", build); return url.href; };`,
];

export function workspaceLoaderScript(
  items: readonly UiContribution[],
  rootComponentId?: string,
  localization = false,
  buildSha?: string,
): string {
  const bootExtra = bootBuildShaArg(buildSha);
  return [
    `import { boot, deferReactComponent } from "/web.js";`,
    localization ? `import { startLocalization } from "@madarch/contract-localization";` : "",
    localization
      ? `await startLocalization(await fetch("/api/locales").then((r) => r.ok ? r.json() : {}).catch(() => ({}))).catch(() => undefined);`
      : "",
    ...BUILD_URL_LINES,
    `const items = ${JSON.stringify(items)};`,
    `const rootId = ${JSON.stringify(rootComponentId ?? null)};`,
    `const lazyLoader = (url) => { let attempt = 0; return () => { const suffix = attempt === 0 ? "" : (url.includes("?") ? "&" : "?") + "retry=" + String(attempt); attempt += 1; return import(buildUrl(url + suffix)).then((mod) => mod.default); }; };`,
    `const badExport = (it, mod) => it.slot === "component" ? typeof mod.default !== "function" : mod.default !== undefined && typeof mod.default !== "function";`,
    `const loadItem = async (item, validateReplacement = false) => {
      try {
        if (item.slot === "theme") {
          if (item.runtimeUrl) await import(buildUrl(item.runtimeUrl));
          return { ok: true, source: item, skip: true };
        }
        if (item.slot === "object-extension") return { ok: true, source: item, item };
        if (item.slot === "renderer") return { ok: true, source: item, item: { slot: "renderer", declaration: item, handler: { load: lazyLoader(item.url) } } };
        const deferred = item.slot === "component" && item.framework === "react" && item.componentId !== rootId;
        if (deferred && !validateReplacement)
          return { ok: true, source: item, item: { ...item, render: deferReactComponent(item.componentId, lazyLoader(item.url)) } };
        const mod = await import(buildUrl(item.url));
        if (badExport(item, mod)) throw new Error("Invalid UI module export");
        // Keep each validated revision in its own React tree so hook order can change.
        const render = deferred ? deferReactComponent(item.componentId, () => Promise.resolve(mod.default)) : mod.default;
        return { ok: true, source: item, item: { ...item, render } };
      } catch (err) { return { ok: false, source: item, item, err }; }
    };`,
    ...HOT_RELOAD_LINES,
    `Promise.all(items.map((item) => loadItem(item))).then((res) => { const rootFail = res.find((r) => !r.ok && rootId && r.item.slot === "component" && r.item.componentId === rootId); const themeFail = res.find((r) => !r.ok && r.item.slot === "theme"); const fail = rootFail ?? themeFail; if (fail) { const msg = fail.err instanceof Error ? fail.err.message : (rootFail ? "Root UI module failed to load" : "Theme runtime failed to load"); boot([], rootId, msg); return; } const loaded = res.filter((r) => r.ok && !r.skip); attachLiveReload(boot(loaded.map((r) => r.item), rootId${bootExtra}), loaded.map((r) => r.source)); }, (err) => { boot([], rootId, err instanceof Error ? err.message : "Workspace load failed"); });`,
  ].join("\n");
}
