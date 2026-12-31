import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const entityRowUi: UiToken = { name: "ui.entity-row", version: "1.0.0" };

export function createEntityRow() {
  return uiPlugin(entityRowUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.entity-row",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
