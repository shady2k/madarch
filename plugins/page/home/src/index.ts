import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";
export const homeUi: UiToken = { name: "page.home", version: "1.0.0" };
export function createHome() {
  const entry = new URL("./browser.tsx", import.meta.url).pathname;
  const nodes = [{ componentId: "page.home", instanceId: "home-main" }];
  const page = { id: "home", title: t("project-map"), locales: pageLocales, defaultRoute: { priority: 1 }, nodes };
  const view = uiPlugin(homeUi, [
    { slot: "component", version: "1.0.0", componentId: "page.home", framework: "react", entry },
    { slot: "page", version: "1.0.0", pageId: "home", page },
  ]);
  return {
    ...withCounts(view),
    withNodeProps: (...args: Parameters<typeof view.withNodeProps>) => withCounts(view.withNodeProps(...args)),
  };
}

function withCounts(view: ReturnType<ReturnType<typeof uiPlugin>["withNodeProps"]>) {
  const events = {
    name: "events",
    version: "1.0.0",
    extensions: [
      { slot: "event.subscription", id: "fill.changed", eventVersion: "1.0.0", accessOperation: "fill.status" },
      {
        slot: "event.subscription",
        id: "graph.committed",
        eventVersion: "1.0.0",
        accessOperation: "graph.counts",
        countProjection: "graph.counts.live",
      },
    ],
  };
  return { ...view, manifest: { ...view.manifest, optional: [events] } };
}
