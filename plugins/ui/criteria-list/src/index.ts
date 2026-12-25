import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const criteriaListUi: UiToken = { name: "ui.criteria-list", version: "1.0.0" };

export function createCriteriaList() {
  return uiPlugin(criteriaListUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.criteria-list",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
