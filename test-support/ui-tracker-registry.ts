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
];

export const PEOPLE: Record<string, Record<string, unknown>> = {
  "per-alice": { id: "per-alice", name: "Alice", identity: "user-alice", version: 1 },
  "per-empty": { id: "per-empty", name: "Zero", identity: "user-zero", version: 1 },
  "per-unlinked": { id: "per-unlinked", name: "NoKey", version: 1 },
};

export const STAGES = [
  { id: "stg-1", title: "Discovery", order: 1 },
  { id: "stg-2", title: "Delivery", order: 2 },
];

export const REMOVED_TRACKER = [
  { slot: "page" as const, id: "tracker" },
  { slot: "object-extension" as const, id: "view.tracker:milestone-work" },
  { slot: "object-extension" as const, id: "view.tracker:task-move-stage" },
  { slot: "object-extension" as const, id: "view.tracker:person-tasks" },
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

export function makeOps(withStages: boolean, withTasks: boolean) {
  return [
    ...entityOps("milestone", "milestone", "Milestones", ["name"]),
    ...(withTasks ? entityOps("task", "work.task", "Tasks", ["title", "status"]) : []),
    ...(withStages
      ? [
          { name: "stage.list", owner: "stage", entityKind: "work.stage", description: "" },
          { name: "task.move-stage", owner: "task", description: "" },
        ]
      : []),
    ...entityOps("person", "org.person", "People", ["name"]),
  ];
}
