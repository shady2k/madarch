import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const syntaxTokenUi: UiToken = { name: "ui.syntax-token", version: "1.0.0" };

export function createSyntaxToken() {
  return uiPlugin(syntaxTokenUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.syntax-token",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
