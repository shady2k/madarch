import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const relationRailUi: UiToken = { name: "ui.relation-rail", version: "1.0.0" };

export function createRelationRail() {
  return uiPlugin(relationRailUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.relation-rail",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
