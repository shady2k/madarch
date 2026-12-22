import { uiPlugin, type UiModule, type UiObjectExtension, type UiToken } from "@madarch/contract-ui";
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

const ext = (extensionId: string, extension: UiObjectExtension): UiModule => ({
  slot: "object-extension",
  version: "1.0.0",
  extensionId,
  extension,
});

function buildPage(c: TrackerConfig): UiModule {
  return {
    slot: "page",
    version: "1.0.0",
    pageId: "tracker",
    page: {
      id: "tracker",
      title: t("title"),
      locales: pageLocales,
      route: { prefix: "tracker" },
      nav: { icon: "activity", section: "top", anyOperation: [c.taskOperation] },
      requiresAll: [c.taskOperation],
      nodes: [{ componentId: "view.tracker", instanceId: "tracker-main", props: c }],
    },
  };
}

function buildExtensions(c: TrackerConfig): readonly UiModule[] {
  const moveProps = { ...c, moveOperation: c.moveStageOperation };
  return [
    ext("view.tracker:milestone-work", {
      kind: "tab",
      entityKind: c.milestoneKind,
      label: t("work-tab"),
      locales: workTabLocales,
      order: 10,
      defaultPriority: 100,
      requiresAll: [c.taskOperation],
      node: { componentId: "view.tracker.milestone-work", instanceId: "milestone-work", props: c },
    }),
    ext("view.tracker:task-move-stage", {
      kind: "action",
      entityKind: c.taskKind,
      label: t("move-stage-action"),
      locales: moveStageLocales,
      order: 10,
      requiresAll: [c.moveStageOperation, c.stageOperation],
      node: { componentId: "view.tracker.task-move-stage", instanceId: "task-move-stage", props: moveProps },
    }),
    ext("view.tracker:person-tasks", {
      kind: "block",
      entityKind: c.personKind,
      label: t("my-tasks-block"),
      locales: myTasksLocales,
      order: 10,
      requiresAll: [c.taskOperation],
      node: { componentId: "view.tracker.person-tasks", instanceId: "person-tasks", props: c },
    }),
  ];
}

export function createTracker(config: TrackerConfig) {
  return uiPlugin(trackerUi, [...COMPONENTS, buildPage(config), ...buildExtensions(config)]);
}
