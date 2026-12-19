import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const relationsUi: UiToken = { name: "view.relations.v1" };
export function createRelations() {
  return uiPlugin(relationsUi, { slot: "relations", entry: new URL("./browser.ts", import.meta.url).pathname });
}
