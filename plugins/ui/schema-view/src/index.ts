import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const schemaViewUi: UiToken = { name: "ui.schema-view", version: "1.0.0" };

export function createSchemaView() {
  return uiPlugin(schemaViewUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.schema-view",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
