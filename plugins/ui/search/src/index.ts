import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const searchUi: UiToken = { name: "ui.search.v1" };
export function createSearch() {
  return uiPlugin(searchUi, {
    slot: "component.v1",
    componentId: "ui.search",
    entry: new URL("./browser.ts", import.meta.url).pathname,
  });
}
