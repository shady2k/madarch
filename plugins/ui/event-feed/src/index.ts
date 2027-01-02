import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const eventFeedUi: UiToken = { name: "ui.event-feed", version: "1.0.0" };

export function createEventFeed() {
  return uiPlugin(eventFeedUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.event-feed",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
