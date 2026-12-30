import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const labels = {
  en: { check: "Checks criterion", verify: "Verifies requirement", inverse: "Verified by test" },
  ru: { check: "Проверяет критерий", verify: "Проверяет требование", inverse: "Проверяется тестом" },
} as const;

async function openTypePage(page: CdpPage, url: string, language: string, owner: string): Promise<string> {
  await page.navigate(`${url}/?ui=${language}#catalog?type=${owner}.list`);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='type-relation-groups']"))`, 55_000);
  await page.evalJs(
    `document.querySelectorAll('[data-testid^="type-relations-"][data-testid$="-toggle"]').forEach((button) => button.click())`,
  );
  return page.evalJs<string>(`document.querySelector("[data-testid='catalog-type-page']").textContent`);
}

async function assertRequirementTypePage(page: CdpPage, url: string, language: "en" | "ru"): Promise<void> {
  const text = await openTypePage(page, url, language, "requirement");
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
  const { inverse, verify } = labels[language];
  assert.ok(text.includes(`${inverse} · `), inverse);
  assert.ok(!text.includes(`${verify} · `), verify);
}

for (const language of ["en", "ru"] as const) {
  void test(
    `catalog shows directional relation labels on the full type page (${language})`,
    {
      timeout: 120_000,
    },
    async () => {
      const server = await startBrowserServer(PG_URL, undefined, process.env.MADARCH_BROWSER_BINARY);
      const page = await launchCdpPage();
      try {
        await server.invoke("workspace.create", {
          name: "Relation labels",
          template: "product-management",
          contentLanguage: language,
        });
        await page.navigate(`${server.url}/health`);
        const login = await page.evalJs<number>(
          `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
        );
        assert.equal(login, 204);
        await page.evalJs(`localStorage.setItem("madarch.language", ${JSON.stringify(language)})`);
        await page.navigate(`${server.url}/?ui=${language}#catalog`);
        await page.waitFor('Boolean(document.querySelector(".cat-page"))', 55_000);
        await assertRequirementTypePage(page, server.url, language);

        const { check, verify } = labels[language];
        const testCase = await openTypePage(page, server.url, language, "test-case");
        assert.ok(testCase.includes(`${check} · `), check);
        assert.ok(testCase.includes(`${verify} · `), verify);
        assert.equal(await page.evalJs(`Boolean(document.querySelector("[role=dialog]"))`), false);
      } finally {
        await page.close();
        await server.stop();
      }
    },
  );
}
