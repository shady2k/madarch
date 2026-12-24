import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const labels = {
  en: ["Refines", "Incoming: Refines", "Satisfies", "Incoming: Satisfies"],
  ru: ["Уточняет", "Входящая: Уточняет", "Удовлетворяет", "Входящая: Удовлетворяет"],
} as const;

async function typeSheet(page: CdpPage, owner: string): Promise<string> {
  const row = `document.querySelector("[data-testid=catalog-row-${owner}] button")`;
  await page.waitFor(`Boolean(${row})`);
  await page.evalJs(`${row}.click()`);
  await page.waitFor('Boolean(document.querySelector("[role=dialog] .cat-preview"))');
  return page.evalJs<string>('document.querySelector("[role=dialog] .cat-preview").textContent');
}

for (const language of ["en", "ru"] as const) {
  void test(
    `catalog finds directional relation labels and shows them in the type sheet (${language})`,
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
          plugins: ["requirement", "person"],
        });
        await page.navigate(server.url);
        await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
        await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
        const search = encodeURIComponent(labels[language][1]);
        await page.navigate(`${server.url}/?testLanguage=${language}#catalog?q=${search}`);
        const text = await typeSheet(page, "requirement");
        for (const label of labels[language]) assert.ok(text.includes(label), label);

        const authorLabel = language === "ru" ? "Автор для" : "Author of";
        await page.navigate(
          `${server.url}/?testLanguage=${language}&type=person#catalog?q=person`,
        );
        const person = await typeSheet(page, "person");
        assert.ok(person.includes(authorLabel), authorLabel);
        assert.doesNotMatch(person, /authoredBy/);
      } finally {
        await page.close();
        await server.stop();
      }
    },
  );
}
