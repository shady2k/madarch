import "../plugins/renderer/mermaid/src/dom-init.ts";
import type { ReactElement } from "react";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { record, type UiModule } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { trackerUi } from "../plugins/view/tracker/src/index.ts";
import { SharedReact } from "../tests/ui-platform-widgets.ts";
import * as reg from "./ui-tracker-registry.ts";

const { createRoot } = __modules["react-dom/client"] as {
  createRoot: (node: HTMLElement) => { render(node: ReactElement): void; unmount(): void };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
export function trackerModules(): readonly UiModule[] {
  const plugin = workspaceUiPlugins().plugins.find((p) => p.manifest.id === trackerUi.name);
  if (!plugin) throw new Error("Missing tracker plugin");
  let out: unknown;
  void plugin.setup({ provide: (_t, v) => (out = v) } as Parameters<typeof plugin.setup>[0]);
  return (Array.isArray(out) ? out : [out]) as readonly UiModule[];
}
export function trackerContributions(): BrowserContribution[] {
  return trackerModules().map((m): BrowserContribution => {
    if (m.slot === "object-extension") return m;
    if (m.slot === "page") return { ...m, url: "/tracker-page.js" };
    if (m.slot === "component")
      return { ...m, url: `/${m.componentId}.js`, render: reg.TRACKER_RENDERS[m.componentId] as never };
    throw new Error(`Unexpected slot: ${m.slot}`);
  });
}
const baseContributions = (): BrowserContribution[] => [
  ...Object.entries(reg.BASE_COMPONENTS).map(
    ([componentId, render]): BrowserContribution => ({
      slot: "component",
      version: "1.0.0",
      url: `/${componentId}.js`,
      componentId,
      framework: "react",
      render: render as never,
    }),
  ),
  reg.OBJECT_PAGE,
];
export const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
const idStr = (inp: Record<string, unknown>): string => (typeof inp.id === "string" ? inp.id : "");
const rawUrl = (i: string | Request | URL) => (typeof i === "string" ? i : i instanceof URL ? i.href : i.url);
const bodyObj = (init?: RequestInit) =>
  record(typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : {}) ?? {};

interface FixtureLog {
  readonly moved: unknown[];
  readonly taskListQueries: Record<string, unknown>[];
  readonly stageQueries: Record<string, unknown>[];
  opsFetches: number;
  taskGets: number;
  failMove: boolean;
}

function filterTasks(inp: Record<string, unknown>) {
  const byAssignee =
    typeof inp.assignee === "string" ? reg.TASKS.filter((t) => t.assignee === inp.assignee) : reg.TASKS;
  const stage = typeof inp.partOf === "string" && reg.STAGES.some((s) => s.id === inp.partOf) ? inp.partOf : "";
  return stage ? byAssignee.filter((t) => (reg.TASK_OUTGOING[t.id] ?? []).some((e) => e.toId === stage)) : byAssignee;
}

function respondTask(op: string, inp: Record<string, unknown>, log: FixtureLog) {
  if (op === "task.schema") return { fieldRules: { status: { type: "enum", values: ["todo", "done"] } } };
  if (op === "task.list") {
    log.taskListQueries.push(inp);
    const items = filterTasks(inp);
    return { items, total: items.length };
  }
  if (op === "task.get") {
    log.taskGets += 1;
    const id = idStr(inp);
    return { entity: reg.TASKS.find((t) => t.id === id), outgoing: reg.TASK_OUTGOING[id] ?? [], incoming: [] };
  }
  if (op === "task.move-stage")
    return (log.moved.push(inp), log.failMove ? { __error: true } : { outcome: "committed" });
  return undefined;
}

const respondPerson = (inp: Record<string, unknown>) => {
  const e = reg.PEOPLE[idStr(inp)];
  return e
    ? { entity: e.entity, incoming: [], outgoing: [], ...(e.assignmentKey ? { assignmentKey: e.assignmentKey } : {}) }
    : null;
};

function respondOther(op: string, inp: Record<string, unknown>, log: FixtureLog) {
  if (op === "milestone.list")
    return { items: Object.values(reg.MILESTONES), total: Object.keys(reg.MILESTONES).length };
  if (op === "milestone.get")
    return reg.MILESTONES[idStr(inp)] ? { entity: reg.MILESTONES[idStr(inp)], incoming: [], outgoing: [] } : null;
  if (op === "stage.list") {
    log.stageQueries.push(inp);
    const items = typeof inp.partOf === "string" ? reg.STAGES.filter((s) => s.partOf === inp.partOf) : [];
    return { items, total: items.length };
  }
  return op === "person.get" ? respondPerson(inp) : { items: [], total: 0 };
}

function makeFetch(getOps: () => ReturnType<typeof reg.makeOps>, log: FixtureLog) {
  return (input: string | Request | URL, init?: RequestInit) => {
    const raw = rawUrl(input);
    if (raw.startsWith("/api/operations?")) return ((log.opsFetches += 1), Promise.resolve(Response.json(getOps())));
    const op = new URL(raw, "http://127.0.0.1").searchParams.get("name") ?? "";
    const inp = bodyObj(init);
    const value = respondTask(op, inp, log) ?? respondOther(op, inp, log);
    const status = record(value)?.__error ? 403 : 200;
    return Promise.resolve(Response.json(status === 403 ? { error: "Forbidden" } : { value }, { status }));
  };
}

async function mountWorkspace(
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
  fetchFixture: ReturnType<typeof makeFetch>,
  href: string,
  run: (host: HTMLElement) => Promise<void> | void,
) {
  const [savedFetch, savedHref] = [globalThis.fetch, location.href];
  const host = document.body.appendChild(document.createElement("div"));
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
    globalThis.fetch = savedFetch;
    history.replaceState(null, "", savedHref);
    host.remove();
  }
}

function makeLog(): FixtureLog {
  return { moved: [], taskListQueries: [], stageQueries: [], opsFetches: 0, taskGets: 0, failMove: false };
}

export function createTrackerHarness(opts?: {
  trackerEnabled?: boolean;
  withStageList?: boolean;
  withMoveStage?: boolean;
}) {
  const st = { tasks: true, stageList: opts?.withStageList ?? true, moveStage: opts?.withMoveStage ?? true };
  const log = makeLog();
  const base = baseContributions();
  const slots = loadSlots(opts?.trackerEnabled === false ? base : [...base, ...trackerContributions()]);
  const access = createVersionBus();
  const fetchFixture = makeFetch(() => reg.makeOps(st.stageList, st.moveStage, st.tasks), log);
  const disableTracker = () => {
    slots.update({ changed: [], removed: reg.REMOVED_TRACKER });
  };
  const enableTracker = () => {
    slots.update([...trackerContributions(), ...trackerContributions()]);
  };
  const revokeTasks = () => {
    st.tasks = st.stageList = st.moveStage = false;
  };
  const mount = (href: string, run: (h: HTMLElement) => Promise<void> | void) =>
    mountWorkspace(slots, access, fetchFixture, href, run);
  return { slots, access, log, mount, disableTracker, enableTracker, revokeTasks };
}
