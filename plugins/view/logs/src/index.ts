import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiModule, type UiPageNavigation, type UiToken } from "@madarch/contract-ui";
export const logsUi: UiToken = { name: "view.logs", version: "1.0.0" };
function pair(id: string, title: string, entry: string, nav?: UiPageNavigation): readonly UiModule[] {
  const componentId = `view.${id}`;
  const page = {
    id,
    title,
    locales: pageLocales,
    route: { prefix: id },
    ...(nav ? { nav } : {}),
    nodes: [{ componentId, instanceId: `${id}-main` }],
  };
  return [
    { slot: "component", version: "1.0.0", componentId, framework: "react", entry },
    { slot: "page", version: "1.0.0", pageId: id, page },
  ];
}
export const createLogs = () =>
  uiPlugin(logsUi, [
    ...pair("logs", t("title"), new URL("./browser.tsx", import.meta.url).pathname),
    ...pair("events", t("events-title"), new URL("./events.tsx", import.meta.url).pathname, {
      icon: "activity",
      section: "top",
      anyOperation: ["events.list"],
    }),
  ]);
