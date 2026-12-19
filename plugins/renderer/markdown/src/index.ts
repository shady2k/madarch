import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const markdownUi: UiToken = { name: "ui.renderer.markdown.v1" };
export function createMarkdown() {
  return uiPlugin(markdownUi, {
    slot: "renderer.v1",
    entry: new URL("./browser.ts", import.meta.url).pathname,
    formats: ["markdown"],
  });
}
