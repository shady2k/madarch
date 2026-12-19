import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const objectPageUi: UiToken = { name: "view.object-page.v1" };
export function createObjectPage() {
  return uiPlugin(objectPageUi, { slot: "object", entry: new URL("./browser.ts", import.meta.url).pathname });
}
