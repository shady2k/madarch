import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiContribution, UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { translatePage } from "../plugins/interface/web/src/translate-operations.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { createThemeDefault, themeDefaultUi } from "../plugins/ui/theme-default/src/index.ts";
import { createLogs, logsUi } from "../plugins/view/logs/src/index.ts";
import { startWebServer } from "./ui-platform-widgets.ts";

function findPage(entries: readonly UiContribution[], pageId: string): UiPageDefinition {
  const entry = entries.find((item) => item.slot === "page" && item.pageId === pageId);
  assert.ok(entry?.page, `expected page contribution for ${pageId}`);
  return entry.page;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else if (port > 0) resolve(port);
        else reject(new Error("Failed to allocate ephemeral port"));
      });
    });
  });
}

void test("/api/ui exposes separate EN/RU titles for logs and events pages without cross-leakage", async () => {
  const prior = localization();
  const preference = localStorage.getItem("madarch.language");
  const language = document.documentElement.lang;
  const port = await getFreePort();
  const server = startWebServer(port, createThemeDefault(), themeDefaultUi, [logsUi], [createLogs()]);
  await server.start();
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/api/ui`);
    assert.equal(res.status, 200);
    const entries = (await res.json()) as UiContribution[];
    const logsPage = findPage(entries, "logs");
    const eventsPage = findPage(entries, "events");

    assert.deepEqual(logsPage.locales, { en: { title: "Fill logs" }, ru: { title: "Логи заполнения" } });
    assert.deepEqual(eventsPage.locales, { en: { title: "Event Feed" }, ru: { title: "Лента событий" } });
    assert.deepEqual(eventsPage.nav, { icon: "activity", section: "top", anyOperation: ["events.list"] });

    await bootLocalization({});
    const i18n = localization();
    assert.ok(i18n);

    i18n.select("en");
    assert.equal(translatePage("logs", logsPage).title, "Fill logs");
    assert.equal(translatePage("events", eventsPage).title, "Event Feed");

    i18n.select("ru");
    assert.equal(translatePage("logs", logsPage).title, "Логи заполнения");
    assert.equal(translatePage("events", eventsPage).title, "Лента событий");
  } finally {
    installLocalization(prior);
    document.documentElement.lang = language;
    if (preference === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", preference);
    await server.stop();
  }
});
