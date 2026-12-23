import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { locales, t } from "./messages.ts";
import { TASK_TYPE_RULE } from "./spec.ts";

export const taskUi: UiToken = { name: "entity.task.ui", version: "1.0.0" };
const moveEntry = new URL("./move-stage.tsx", import.meta.url).pathname;
const moveStageLocales = {
  en: { label: locales.en["move-stage-action"] },
  ru: { label: locales.ru["move-stage-action"] },
};

export function createTaskUi() {
  return uiPlugin(taskUi, [
    { slot: "component", version: "1.0.0", componentId: "entity.task.move-stage", framework: "react", entry: moveEntry },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.task:move-stage",
      extension: {
        kind: "action",
        entityKind: TASK_TYPE_RULE.kind,
        label: t("move-stage-action"),
        locales: moveStageLocales,
        order: 10,
        requiresAll: ["task.move-stage", "stage.list"],
        node: { componentId: "entity.task.move-stage", instanceId: "task-move-stage" },
      },
    },
  ]);
}
