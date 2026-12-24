import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const onboardingUi: UiToken = { name: "page.onboarding", version: "1.0.0" };
export function createOnboarding() {
  return uiPlugin(onboardingUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "page.onboarding",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "onboarding",
      page: {
        id: "onboarding",
        title: t("onboarding"),
        locales: pageLocales,
        route: { prefix: "onboarding" },
        defaultRoute: {
          priority: 10,
          when: { operation: "workspace.current", select: "workspace", exists: false },
        },
        nodes: [{ componentId: "page.onboarding", instanceId: "onboarding-main" }],
      },
    },
  ]);
}
