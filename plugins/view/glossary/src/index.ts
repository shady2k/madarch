import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { pageLocales, t } from "./messages.ts";

export const glossaryUi: UiToken = { name: "view.glossary", version: "1.0.0" };

export function createGlossary() {
  return uiPlugin(glossaryUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.glossary",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
      pageId: "glossary",
      page: {
        id: "glossary",
        title: t("title"),
        locales: pageLocales,
        route: { prefix: "glossary" },
        nav: { icon: "book-open", section: "top" },
        nodes: [{ componentId: "view.glossary", instanceId: "glossary-main" }],
      },
    },
  ]);
}
