import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const relationsUi: UiToken = { name: "view.relations", version: "1.0.0" };
export function createRelations() {
  return uiPlugin(relationsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "view.relations",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
