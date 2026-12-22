import type { UiReactComponent, UiShellProps } from "../packages/contracts/ui/src/index.ts";
import type { BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { SharedReact } from "../tests/ui-platform-widgets.ts";
import ObjectPage from "../plugins/view/object-page/src/browser.tsx";
import Collection from "../plugins/view/collection/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import TrackerView from "../plugins/view/tracker/src/browser.tsx";
import MilestoneWorkExtension from "../plugins/view/tracker/src/work.tsx";
import MoveStageAction from "../plugins/view/tracker/src/move-stage.tsx";
import PersonTasksBlock from "../plugins/view/tracker/src/assignment.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Charts from "../plugins/ui/charts/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Filter from "../plugins/ui/filter-bar/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";

export const TRACKER_RENDERS: Record<string, unknown> = {
  "view.tracker": TrackerView,
  "view.tracker.milestone-work": MilestoneWorkExtension,
  "view.tracker.task-move-stage": MoveStageAction,
  "view.tracker.person-tasks": PersonTasksBlock,
};

const Shell: UiReactComponent<UiShellProps> = ({ props }) => SharedReact.createElement("main", null, props?.children);
export const BASE_COMPONENTS: Record<string, unknown> = {
  "ui.shell": Shell,
  "view.object": ObjectPage,
  "view.collection": Collection,
  "view.relations": RelationsView,
  "ui.tabs": Tabs,
  "ui.page-header": Header,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.badge": Badge,
  "ui.card": Card,
  "ui.charts": Charts,
  "ui.table": Table,
  "ui.filter-bar": Filter,
  "ui.input": Input,
  "ui.disclosure": Disclosure,
  "ui.definition-list": Definitions,
  "ui.alert": Alert,
  "ui.dialog": Dialog,
  "ui.icon": Icon,
};

export const OBJECT_PAGE: BrowserContribution = {
  slot: "page",
  version: "1.0.0",
  url: "/object.js",
  pageId: "object",
  page: {
    id: "object",
    title: "Object",
    route: { prefix: "collection", arity: 3 },
    nodes: [{ componentId: "view.object", instanceId: "object-main" }],
  },
};

export const TASKS = [
  { id: "tsk-1", title: "Ship tracker", entityType: "task", status: "done", assignee: "user-alice", version: 3 },
  { id: "tsk-2", title: "Wire stages", entityType: "task", status: "todo", assignee: "user-bob", version: 2 },
  { id: "tsk-ambiguous", title: "Ambiguous task", entityType: "task", status: "todo", version: 1 },
  { id: "tsk-no-ms", title: "Stage-only task", entityType: "task", status: "todo", version: 1 },
];

const partOf = (id: string, toId: string) => ({ id, relationType: "partOf", toId, active: true });
export const TASK_OUTGOING: Record<string, readonly Record<string, unknown>[]> = {
  "tsk-1": [partOf("e-stage", "stg-1"), partOf("e-ms", "ms-1")],
  "tsk-2": [partOf("e-ms-2", "ms-1"), partOf("e-stage-2", "stg-1")],
  "tsk-ambiguous": [partOf("e-amb-1", "ms-1"), partOf("e-amb-2", "ms-2")],
  "tsk-no-ms": [partOf("e-only-stg", "stg-1")],
};

export const MILESTONES: Record<string, Record<string, unknown>> = {
  "ms-1": { id: "ms-1", name: "Stage 2", status: "active", criteria: ["Keep card clean"], version: 1 },
  "ms-2": { id: "ms-2", name: "Stage 3", status: "active", version: 1 },
};
const person = (id: string, name: string, identity: string, assignmentKey?: string) => ({
  entity: { id, name, identity, version: 1 },
  ...(assignmentKey ? { assignmentKey } : {}),
});
export const PEOPLE: Record<string, { readonly entity: Record<string, unknown>; readonly assignmentKey?: string }> = {
  "per-alice": person("per-alice", "Alice", "user-alice", "user-alice"),
  "per-empty": person("per-empty", "Zero", "user-zero", "user-zero"),
  "per-arbitrary": person("per-arbitrary", "SameText", "user-alice"),
};
export const STAGES = [
  { id: "stg-1", title: "Discovery", order: 1, partOf: "ms-1" },
  { id: "stg-2", title: "Delivery", order: 2, partOf: "ms-1" },
];
export const REMOVED_TRACKER = [
  { slot: "page" as const, id: "tracker" },
  ...["milestone-work", "task-move-stage", "person-tasks"].map((k) => ({
    slot: "object-extension" as const,
    id: `view.tracker:${k}`,
  })),
];

const entityOps = (p: string, entityKind: string, label: string, columns: string[]) => [
  { name: `${p}.get`, owner: p, description: "" },
  {
    name: `${p}.list`,
    owner: p,
    entityKind,
    description: "",
    collection: {
      label,
      space: "Work",
      columns,
      detail: {
        operation: `${p}.get`,
        inputField: "id",
        idField: "id",
        entityField: "entity",
        incomingField: "incoming",
        outgoingField: "outgoing",
      },
    },
  },
];
const op = (name: string, owner: string, entityKind?: string) => ({
  name,
  owner,
  ...(entityKind ? { entityKind } : {}),
  description: "",
});
export const makeOps = (stageList: boolean, moveStage: boolean, tasks: boolean) => [
  ...entityOps("milestone", "milestone", "Milestones", ["name"]),
  ...(tasks ? [...entityOps("task", "work.task", "Tasks", ["title", "status"]), op("task.schema", "task")] : []),
  ...(stageList ? [op("stage.list", "stage", "work.stage")] : []),
  ...(moveStage ? [op("task.move-stage", "task")] : []),
  ...entityOps("person", "org.person", "People", ["name"]),
];

export const makeSseReader = <T>(reader: ReadableStreamDefaultReader<Uint8Array>) => {
  const dec = new TextDecoder();
  let buf = "";
  const take = (ev: string, pred?: (d: T) => boolean): T | undefined => {
    const blocks = buf.split("\n\n");
    for (let i = 0; i < blocks.length - 1; i++) {
      const b = blocks[i] ?? "";
      const line = b.includes(`event: ${ev}\n`) ? b.split("\n").find((l) => l.startsWith("data: ")) : undefined;
      const data = line ? (JSON.parse(line.slice(6)) as T) : undefined;
      if (data === undefined || (pred && !pred(data))) continue;
      return ((buf = [...blocks.slice(0, i), ...blocks.slice(i + 1)].join("\n\n")), data);
    }
    return undefined;
  };
  return async (ev: string, pred?: (d: T) => boolean): Promise<T> => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hit = take(ev, pred);
      if (hit) return hit;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => {
          setTimeout(() => {
            rej(new Error(`SSE timeout: ${ev}`));
          }, 3000);
        }),
      ]);
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
    }
    const hit = take(ev, pred);
    if (!hit) throw new Error(`Missing SSE event ${ev}`);
    return hit;
  };
};
