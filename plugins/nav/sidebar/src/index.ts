import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sidebarUi: UiToken = { name: "ui.sidebar", version: "1.0.0" };

export function createSidebar() {
  const view = uiPlugin(sidebarUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "nav.sidebar",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "component",
      version: "1.0.0",
      componentId: "nav.sidebar.pin",
      framework: "react",
      entry: new URL("./pin-button.tsx", import.meta.url).pathname,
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
