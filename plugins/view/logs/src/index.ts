import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiPageDefinition, type UiPageNavigation, type UiToken } from "@madarch/contract-ui";
export const logsUi: UiToken = { name: "view.logs", version: "1.0.0" };
const locales = { logs: pageLocales("title"), events: pageLocales("events-title") };
const logsEntry = new URL("./browser.tsx", import.meta.url).pathname;
const eventsEntry = new URL("./events.tsx", import.meta.url).pathname;
const page = (id: "logs" | "events", componentId: string, title: string, nav?: UiPageNavigation): UiPageDefinition => ({
  id,
  title,
  locales: locales[id],
  route: { prefix: id },
  ...(nav ? { nav } : {}),
  nodes: [{ componentId, instanceId: `${id}-main` }],
});
const evNav: UiPageNavigation = { icon: "activity", section: "bottom", anyOperation: ["events.list"] };
export const createLogs = () =>
  uiPlugin(logsUi, [
    { slot: "component", version: "1.0.0", componentId: "view.logs", framework: "react", entry: logsEntry },
    { slot: "page", version: "1.0.0", pageId: "logs", page: page("logs", "view.logs", t("title")) },
    { slot: "component", version: "1.0.0", componentId: "view.events", framework: "react", entry: eventsEntry },
    { slot: "page", version: "1.0.0", pageId: "events", page: page("events", "view.events", t("events-title"), evNav) },
  ]);
