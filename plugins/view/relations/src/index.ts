import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const relationsUi: UiToken = { name: "view.relations.v1" };
export function createRelations() {
  return uiPlugin(relationsUi, {
    slot: "component.v1",
    componentId: "view.relations",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
