import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const onboardingUi: UiToken = { name: "view.onboarding", version: "1.0.0" };
export function createOnboarding() {
  return uiPlugin(onboardingUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.onboarding",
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
        defaultRoute: {
          priority: 10,
          when: { operation: "workspace.current", select: "workspace", exists: false },
        },
        nodes: [{ componentId: "view.onboarding", instanceId: "onboarding-main" }],
      },
    },
  ]);
}
