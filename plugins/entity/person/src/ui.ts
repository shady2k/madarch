import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { locales, t } from "./messages.ts";
import { schema } from "./schema.ts";

export const personUi: UiToken = { name: "entity.person.ui", version: "1.0.0" };
const tasksEntry = new URL("./tasks.tsx", import.meta.url).pathname;
const myTasksLocales = { en: { label: locales.en["my-tasks-block"] }, ru: { label: locales.ru["my-tasks-block"] } };

export function createPersonUi() {
  return uiPlugin(personUi, [
    { slot: "component", version: "1.0.0", componentId: "entity.person.tasks", framework: "react", entry: tasksEntry },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.person:tasks",
      extension: {
        kind: "block",
        entityKind: schema.kind,
        label: t("my-tasks-block"),
        locales: myTasksLocales,
        order: 10,
        requiresAll: ["graph.search"],
        node: { componentId: "entity.person.tasks", instanceId: "person-tasks" },
      },
    },
  ]);
}
