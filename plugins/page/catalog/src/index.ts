import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { pageLocales, t } from "./messages.ts";

export const catalogUi: UiToken = { name: "page.catalog", version: "1.0.0" };

export function createCatalog() {
  const view = uiPlugin(catalogUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.catalog",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "catalog",
      page: {
        id: "catalog",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "catalog" },
        nav: { icon: "layout-grid", section: "top" },
        nodes: [{ componentId: "page.catalog", instanceId: "catalog-main" }],
      },
    },
  ]);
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
