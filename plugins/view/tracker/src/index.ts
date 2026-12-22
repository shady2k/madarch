import { uiPlugin, type UiModule, type UiToken } from "@madarch/contract-ui";
import { moveStageLocales, myTasksLocales, pageLocales, t, workTabLocales } from "./messages.ts";

export const trackerUi: UiToken = { name: "view.tracker", version: "1.0.0" };

const TASK_LIST_OP = "task.list";
const STAGE_LIST_OP = "stage.list";
const MOVE_STAGE_OP = "task.move-stage";

const COMPONENTS: readonly UiModule[] = [
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.milestone-work",
    framework: "react",
    entry: new URL("./work.tsx", import.meta.url).pathname,
  },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.task-move-stage",
    framework: "react",
    entry: new URL("./move-stage.tsx", import.meta.url).pathname,
  },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.person-tasks",
    framework: "react",
    entry: new URL("./assignment.tsx", import.meta.url).pathname,
  },
];

const PAGE: UiModule = {
  slot: "page",
  version: "1.0.0",
  pageId: "tracker",
  page: {
    id: "tracker",
    title: t("title"),
    locales: pageLocales,
    route: { prefix: "tracker" },
    nav: { icon: "activity", section: "top", anyOperation: [TASK_LIST_OP] },
    requiresAll: [TASK_LIST_OP],
    nodes: [
      {
        componentId: "view.tracker",
        instanceId: "tracker-main",
        props: { taskOperation: TASK_LIST_OP, milestoneKind: "milestone" },
      },
    ],
  },
};

const EXTENSIONS: readonly UiModule[] = [
  {
    slot: "object-extension",
    version: "1.0.0",
    extensionId: "view.tracker:milestone-work",
    extension: {
      kind: "tab",
      entityKind: "milestone",
      label: t("work-tab"),
      locales: workTabLocales,
      order: 10,
      defaultPriority: 100,
      requiresAll: [TASK_LIST_OP],
      node: {
        componentId: "view.tracker.milestone-work",
        instanceId: "milestone-work",
        props: { taskOperation: TASK_LIST_OP, stageOperation: STAGE_LIST_OP },
      },
    },
  },
  {
    slot: "object-extension",
    version: "1.0.0",
    extensionId: "view.tracker:task-move-stage",
    extension: {
      kind: "action",
      entityKind: "work.task",
      label: t("move-stage-action"),
      locales: moveStageLocales,
      order: 10,
      requiresAll: [MOVE_STAGE_OP, STAGE_LIST_OP],
      node: {
        componentId: "view.tracker.task-move-stage",
        instanceId: "task-move-stage",
        props: { moveOperation: MOVE_STAGE_OP, stageOperation: STAGE_LIST_OP },
      },
    },
  },
  {
    slot: "object-extension",
    version: "1.0.0",
    extensionId: "view.tracker:person-tasks",
    extension: {
      kind: "block",
      entityKind: "org.person",
      label: t("my-tasks-block"),
      locales: myTasksLocales,
      order: 10,
      requiresAll: [TASK_LIST_OP],
      node: {
        componentId: "view.tracker.person-tasks",
        instanceId: "person-tasks",
        props: { taskOperation: TASK_LIST_OP },
      },
    },
  },
];

export function createTracker() {
  return uiPlugin(trackerUi, [...COMPONENTS, PAGE, ...EXTENSIONS]);
}
