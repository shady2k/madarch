import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const typeDefinitionUi: UiToken = { name: "ui.type-definition", version: "1.0.0" };

export function createTypeDefinition() {
  return uiPlugin(typeDefinitionUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.type-definition",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
