import "../plugins/renderer/mermaid/src/dom-init.ts";
import type { ReactElement } from "react";
import { record, type UiModule } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { createTracker } from "../plugins/view/tracker/src/index.ts";
import { SharedReact } from "../tests/ui-platform-widgets.ts";
import {
  BASE_COMPONENTS,
  makeOps,
  OBJECT_PAGE,
  PEOPLE,
  REMOVED_TRACKER,
  STAGES,
  TASKS,
  TRACKER_RENDERS,
} from "./ui-tracker-registry.ts";

const { createRoot } = __modules["react-dom/client"] as {
  createRoot: (node: HTMLElement) => { render(node: ReactElement): void; unmount(): void };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function trackerContributions(): BrowserContribution[] {
  let out: unknown;
  void createTracker().setup({
    provide: (_t, v) => (out = v),
  } as Parameters<ReturnType<typeof createTracker>["setup"]>[0]);
  return ((Array.isArray(out) ? out : [out]) as readonly UiModule[]).map((m): BrowserContribution => {
    if (m.slot === "object-extension") return m;
    if (m.slot === "page") return { ...m, url: "/tracker-page.js" };
    if (m.slot === "component")
      return { ...m, url: `/${m.componentId}.js`, render: TRACKER_RENDERS[m.componentId] as never };
    throw new Error(`Unexpected slot: ${m.slot}`);
  });
}

function baseContributions(): BrowserContribution[] {
  return [
    ...Object.entries(BASE_COMPONENTS).map(
      ([componentId, render]): BrowserContribution => ({
        slot: "component",
        version: "1.0.0",
        url: `/${componentId}.js`,
        componentId,
        framework: "react",
        render: render as never,
      }),
    ),
    OBJECT_PAGE,
  ];
}

export const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 25));
  });

function respondTask(op: string, inp: Record<string, unknown>, moved: unknown[]) {
  if (op === "task.list") {
    const items = typeof inp.assignee === "string" ? TASKS.filter((t) => t.assignee === inp.assignee) : TASKS;
    return { items, total: items.length };
  }
  if (op === "task.get")
    return {
      entity: TASKS.find((t) => t.id === inp.id),
      outgoing: [{ id: "e1", relationType: "partOf", toId: "ms-1", active: true }],
      incoming: [],
    };
  if (op === "task.move-stage") return (moved.push(inp), { outcome: "committed" });
  return undefined;
}

function respond(op: string, input: unknown, moved: unknown[]) {
  const inp = record(input) ?? {};
  const taskRes = respondTask(op, inp, moved);
  if (taskRes) return taskRes;
  if (op === "milestone.list") return { items: [{ id: "ms-1", name: "Stage 2" }], total: 1 };
  if (op === "milestone.get")
    return {
      entity: { id: "ms-1", name: "Stage 2", status: "active", criteria: ["Keep card clean"], version: 1 },
      incoming: [],
      outgoing: [],
    };
  if (op === "stage.list") return { items: STAGES, total: STAGES.length };
  if (op === "person.get") return { entity: PEOPLE[String(inp.id)], incoming: [], outgoing: [] };
  return { items: [], total: 0 };
}

function makeFetch(getOps: () => ReturnType<typeof makeOps>, moved: unknown[]) {
  return (input: string | Request | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (raw.startsWith("/api/operations?")) return Promise.resolve(Response.json(getOps()));
    const url = new URL(raw, "http://127.0.0.1");
    const op = url.searchParams.get("name") ?? "";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : {};
    return Promise.resolve(Response.json({ value: respond(op, body, moved) }));
  };
}

async function mountWorkspace(
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
  fetchFixture: ReturnType<typeof makeFetch>,
  href: string,
  run: (host: HTMLElement) => Promise<void> | void,
) {
  const saved = { fetch: globalThis.fetch, href: location.href };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  globalThis.fetch = fetchFixture as unknown as typeof fetch;
  try {
    history.replaceState(null, "", href);
    await SharedReact.act(() => {
      root.render(SharedReact.createElement(WorkspaceApp, { slots, access, rootComponentId: "ui.shell" }));
    });
    await flush();
    await run(host);
  } finally {
    await SharedReact.act(() => {
      root.unmount();
    });
    globalThis.fetch = saved.fetch;
    history.replaceState(null, "", saved.href);
    host.remove();
  }
}

export function createTrackerHarness() {
  let withTasks = true;
  let withStages = true;
  const moved: unknown[] = [];
  const slots = loadSlots([...baseContributions(), ...trackerContributions()]);
  const access = createVersionBus();
  const fetchFixture = makeFetch(() => makeOps(withStages, withTasks), moved);
  return {
    slots,
    access,
    moved,
    mount: (href: string, run: (host: HTMLElement) => Promise<void> | void) =>
      mountWorkspace(slots, access, fetchFixture, href, run),
    disableTracker: () => {
      slots.update({ changed: [], removed: REMOVED_TRACKER });
    },
    enableTracker: () => {
      slots.update([...trackerContributions(), ...trackerContributions()]);
    },
    revokeTasks: () => {
      withTasks = false;
      withStages = false;
    },
  };
}
