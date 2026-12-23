import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { locales, t } from "./messages.ts";
import { schema } from "./schema.ts";

export const milestoneUi: UiToken = { name: "entity.milestone.ui", version: "1.0.0" };

type MilestoneWorkConfig = Readonly<Record<string, string | readonly string[]>> & {
  readonly taskOperation: string;
  readonly stageOperation: string;
  readonly titleFields: readonly string[];
};

const workEntry = new URL("./work.tsx", import.meta.url).pathname;
const workTabLocales = { en: { label: locales.en["work-tab"] }, ru: { label: locales.ru["work-tab"] } };

export function createMilestoneUi(c: MilestoneWorkConfig) {
  return uiPlugin(milestoneUi, [
    { slot: "component", version: "1.0.0", componentId: "entity.milestone.work", framework: "react", entry: workEntry },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.milestone:work",
      extension: {
        kind: "tab",
        entityKind: schema.kind,
        label: t("work-tab"),
        locales: workTabLocales,
        order: 10,
        defaultPriority: 100,
        requiresAll: [c.taskOperation],
        node: { componentId: "entity.milestone.work", instanceId: "milestone-work", props: c },
      },
    },
  ]);
}
