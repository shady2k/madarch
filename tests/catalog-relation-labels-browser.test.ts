import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer } from "./ui-browser-cdp.test.ts";

const labels = {
  en: ["Refines", "Incoming: Refines", "Satisfies", "Incoming: Satisfies"],
  ru: ["Уточняет", "Входящая: Уточняет", "Удовлетворяет", "Входящая: Удовлетворяет"],
} as const;

for (const language of ["en", "ru"] as const) {
  void test(
    `catalog finds directional relation labels and shows them on the full type page (${language})`,
    {
      timeout: 45_000,
    },
    async () => {
      const server = await startMemoryWebServer();
      const page = await launchCdpPage();
      try {
        await server.invoke("workspace.create", {
          name: "Relation labels",
          template: "product-management",
          contentLanguage: language,
        });
        await page.navigate(server.url);
        await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
        await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
        const search = encodeURIComponent(labels[language][1]);
        await page.navigate(`${server.url}/?testLanguage=${language}#catalog?q=${search}`);
        const inspect =
          'document.querySelector("[data-testid=catalog-row-requirement] a[href*=\\"type=requirement.list\\"]")';
        await page.waitFor(`Boolean(${inspect})`);
        await page.evalJs(`${inspect}.click()`);
        await page.waitFor(`Boolean(document.querySelector('[data-testid=catalog-type-page]'))`);
        assert.equal(await page.evalJs(`Boolean(document.querySelector('[role=dialog]'))`), false);
        assert.equal(
          await page.evalJs(`location.hash.includes("type=requirement.list")`),
          true,
          "type page must be addressable by hash",
        );
        await page.waitFor(`Boolean(document.querySelector('[data-testid="type-schema-diagram"]'))`);
        assert.equal(
          await page.evalJs(`Boolean(document.querySelector('[data-testid="open-records"]'))`),
          true,
          "type page must expose open records",
        );
        const text = await page.evalJs<string>('document.querySelector("[data-testid=catalog-type-page]").textContent');
        for (const label of labels[language]) assert.ok(text.includes(label), label);
      } finally {
        await page.close();
        await server.stop();
      }
    },
  );
}
