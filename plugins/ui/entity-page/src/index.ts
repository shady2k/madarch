import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const entityPageUi: UiToken = { name: "ui.entity-page", version: "1.0.0" };

export function createEntityPage() {
  return uiPlugin(entityPageUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.entity-page",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
