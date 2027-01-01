import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const typeCatalogUi: UiToken = { name: "ui.type-catalog", version: "1.0.0" };

export function createTypeCatalog() {
  return uiPlugin(typeCatalogUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.type-catalog",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
