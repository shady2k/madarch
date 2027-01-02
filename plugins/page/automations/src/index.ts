import { pageLocales, t } from "./messages.ts";
import type { Plugin } from "@madarch/plugin-api";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const automationsUi: UiToken = { name: "page.automations", version: "1.0.0" };

export function createAutomationsView() {
  const view = uiPlugin(automationsUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.automations",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "automations",
      page: {
        id: "automations",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "automations" },
        nav: { icon: "activity", section: "bottom" },
        nodes: [{ componentId: "page.automations", instanceId: "automations-main" }],
      },
    },
  ]);
  return {
    ...withRunEvents(view),
    withNodeProps: (...args: Parameters<typeof view.withNodeProps>) => withRunEvents(view.withNodeProps(...args)),
  };
}

function withRunEvents(view: Plugin): Plugin {
  return {
    ...view,
    manifest: {
      ...view.manifest,
      optional: [
        {
          name: "events",
          version: "1.0.0",
          extensions: ["started", "finished", "cancelled", "progress"].map((transition) => ({
            slot: "event.subscription",
            id: `automation.run.${transition}`,
            eventVersion: "1.0.0",
            accessOperation: "automation.run.list",
          })),
        },
      ],
    },
  };
}
