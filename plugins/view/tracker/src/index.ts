import { uiPlugin, type UiModule, type UiToken } from "@madarch/contract-ui";
import { moveStageLocales, myTasksLocales, pageLocales, t, workTabLocales } from "./messages.ts";

export const trackerUi: UiToken = { name: "view.tracker", version: "1.0.0" };

type TrackerConfig = Readonly<Record<string, string | readonly string[]>> & {
  readonly taskOperation: string;
  readonly stageOperation: string;
  readonly moveStageOperation: string;
  readonly milestoneKind: string;
  readonly taskKind: string;
  readonly personKind: string;
  readonly titleFields: readonly string[];
};

const trackerEntry = new URL("./browser.tsx", import.meta.url).pathname;
const workEntry = new URL("./work.tsx", import.meta.url).pathname;
const moveEntry = new URL("./move-stage.tsx", import.meta.url).pathname;
const tasksEntry = new URL("./assignment.tsx", import.meta.url).pathname;

const COMPONENTS: readonly UiModule[] = [
  { slot: "component", version: "1.0.0", componentId: "view.tracker", framework: "react", entry: trackerEntry },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.milestone-work",
    framework: "react",
    entry: workEntry,
  },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.task-move-stage",
    framework: "react",
    entry: moveEntry,
  },
  {
    slot: "component",
    version: "1.0.0",
    componentId: "view.tracker.person-tasks",
    framework: "react",
    entry: tasksEntry,
  },
];

const pageDef = (c: TrackerConfig) => ({
  id: "tracker",
  title: t("title"),
  locales: pageLocales,
  route: { prefix: "tracker" },
  nav: { icon: "activity", section: "top" as const, anyOperation: [c.taskOperation] },
  requiresAll: [c.taskOperation],
  nodes: [{ componentId: "view.tracker", instanceId: "tracker-main", props: c }],
});

const workExt = (c: TrackerConfig) => ({
  kind: "tab" as const,
  entityKind: c.milestoneKind,
  label: t("work-tab"),
  locales: workTabLocales,
  order: 10,
  defaultPriority: 100,
  requiresAll: [c.taskOperation],
  node: { componentId: "view.tracker.milestone-work", instanceId: "milestone-work", props: c },
});

const moveExt = (c: TrackerConfig) => ({
  kind: "action" as const,
  entityKind: c.taskKind,
  label: t("move-stage-action"),
  locales: moveStageLocales,
  order: 10,
  requiresAll: [c.moveStageOperation, c.stageOperation],
  node: {
    componentId: "view.tracker.task-move-stage",
    instanceId: "task-move-stage",
    props: { ...c, moveOperation: c.moveStageOperation },
  },
});

const tasksExt = (c: TrackerConfig) => ({
  kind: "block" as const,
  entityKind: c.personKind,
  label: t("my-tasks-block"),
  locales: myTasksLocales,
  order: 10,
  requiresAll: [c.taskOperation],
  node: { componentId: "view.tracker.person-tasks", instanceId: "person-tasks", props: c },
});

export function createTracker(c: TrackerConfig) {
  return uiPlugin(trackerUi, [
    ...COMPONENTS,
    { slot: "page", version: "1.0.0", pageId: "tracker", page: pageDef(c) },
    { slot: "object-extension", version: "1.0.0", extensionId: "view.tracker:milestone-work", extension: workExt(c) },
    { slot: "object-extension", version: "1.0.0", extensionId: "view.tracker:task-move-stage", extension: moveExt(c) },
    { slot: "object-extension", version: "1.0.0", extensionId: "view.tracker:person-tasks", extension: tasksExt(c) },
  ]);
}
