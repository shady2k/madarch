import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const languageSwitcherUi: UiToken = { name: "ui.language-switcher", version: "1.0.0" };

export function createLanguageSwitcher() {
  return uiPlugin(languageSwitcherUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.language-switcher",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
