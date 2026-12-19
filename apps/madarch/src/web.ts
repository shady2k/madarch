import { createWeb } from "@madarch/plugin-web";
import { createSidebar, sidebarUi } from "@madarch/plugin-sidebar";
import { createCollection, collectionUi } from "@madarch/plugin-collection";
import { createObjectPage, objectPageUi } from "@madarch/plugin-object-page";
import { createRelations, relationsUi } from "@madarch/plugin-relations";
import { createOnboarding, onboardingUi } from "@madarch/plugin-onboarding";
import { createMarkdown, markdownUi } from "@madarch/plugin-markdown";
import { createMermaidUi, mermaidUi } from "@madarch/plugin-mermaid";

type Host = Parameters<typeof createWeb>[0];

export function workspaceWeb(host: Pick<Host, "health" | "plugins">) {
  const slots = [sidebarUi, collectionUi, objectPageUi, relationsUi, onboardingUi, markdownUi, mermaidUi];
  const plugins = [
    createSidebar(),
    createCollection(),
    createObjectPage(),
    createRelations(),
    createOnboarding(),
    createMarkdown(),
    createMermaidUi(),
    createWeb(
      {
        ...host,
        port: Number(process.env.MADARCH_WEB_PORT ?? 7823),
        hostname: process.env.MADARCH_WEB_HOST ?? "127.0.0.1",
        ...(process.env.MADARCH_WEB_ORIGIN ? { origin: process.env.MADARCH_WEB_ORIGIN } : {}),
      },
      slots,
    ),
  ];
  const grants = {
    ...Object.fromEntries(slots.map(({ name }) => [name, { read: [], provide: [name] }])),
    web: { read: ["operations.v1", ...slots.map(({ name }) => name)], provide: [] },
  };
  return { plugins, grants };
}
