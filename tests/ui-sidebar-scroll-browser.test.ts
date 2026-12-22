import { test } from "node:test";
import { startMemoryWebServer } from "./ui-browser-cdp.test.ts";
import { runSidebarScrollMatrix, SIDEBAR_EXTRA_PLUGINS } from "./ui-sidebar-scroll-helpers.ts";

void test(
  "browser regression: sidebar pins top/bottom zones and scrolls only middle across desktop, mobile, and low viewports",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await server.invoke("workspace.create", {
        name: "Menu Scroll",
        template: "product-management",
        plugins: [...SIDEBAR_EXTRA_PLUGINS],
        language: "ru",
      });
      await runSidebarScrollMatrix(server.url, ["#", "#catalog", "#glossary", "#events", "#settings"], "memory");
    } finally {
      await server.stop();
    }
  },
);
