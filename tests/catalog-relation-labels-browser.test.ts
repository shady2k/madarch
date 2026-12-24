import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const labels = {
  en: ["Refines", "Incoming: Refines", "Satisfies", "Incoming: Satisfies"],
  ru: ["Уточняет", "Входящая: Уточняет", "Удовлетворяет", "Входящая: Удовлетворяет"],
} as const;

async function openTypePage(page: CdpPage, owner: string): Promise<string> {
  const inspect = `document.querySelector("[data-testid=catalog-row-${owner}] a[href*='type=${owner}.list'], [data-testid=catalog-row-${owner}] button[aria-label]")`;
  await page.waitFor(`Boolean(${inspect})`);
  await page.evalJs(`${inspect}.click()`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='catalog-type-page']"))`);
  return page.evalJs<string>('document.querySelector("[data-testid=\\"catalog-type-page\\"]").textContent');
}

async function assertRequirementTypePage(page: CdpPage, language: "en" | "ru"): Promise<string> {
  const text = await openTypePage(page, "requirement");
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role=dialog]"))`), false);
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
  for (const label of labels[language]) assert.ok(text.includes(label), label);
  return text;
}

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
          plugins: ["requirement", "person"],
        });
        await page.navigate(server.url);
        await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
        await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
        const search = encodeURIComponent(labels[language][1]);
        await page.navigate(`${server.url}/?testLanguage=${language}#catalog?q=${search}`);
        await assertRequirementTypePage(page, language);

        const authorLabel = language === "ru" ? "Автор для" : "Author of";
        await page.navigate(`${server.url}/?testLanguage=${language}#catalog?q=person`);
        const person = await openTypePage(page, "person");
        assert.ok(person.includes(authorLabel), authorLabel);
        assert.doesNotMatch(person, /authoredBy/);
        assert.equal(await page.evalJs(`Boolean(document.querySelector("[role=dialog]"))`), false);
      } finally {
        await page.close();
        await server.stop();
      }
    },
  );
}
