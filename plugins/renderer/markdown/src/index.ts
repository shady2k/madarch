import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const markdownUi: UiToken = { name: "ui.renderer.markdown", version: "1.0.0" };
export function createMarkdown() {
  return uiPlugin(markdownUi, {
    slot: "renderer",
    version: "1.0.0",
    entry: new URL("./browser.ts", import.meta.url).pathname,
    formats: ["markdown"],
  });
}
