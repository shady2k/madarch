import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const definitionListUi: UiToken = { name: "ui.definition-list", version: "1.0.0" };

export function createDefinitionList() {
  return uiPlugin(definitionListUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.definition-list",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
