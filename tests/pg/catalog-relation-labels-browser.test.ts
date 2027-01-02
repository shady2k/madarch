import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const labels = {
  en: { check: "Checks criterion", verify: "Verifies requirement", inverse: "Checked by test" },
  ru: { check: "Проверяет критерий", verify: "Проверяет требование", inverse: "Проверяется тестом" },
} as const;

async function openTypePage(page: CdpPage, url: string, language: string, owner: string): Promise<void> {
  await page.navigate(`${url}/?ui=${language}#catalog?type=${owner}.list`);
  await page.waitFor(
    `document.querySelector("[data-testid='type-passport']")?.textContent.includes(${JSON.stringify(owner)})`,
    55_000,
  );
  await page.waitFor('Boolean(document.querySelector("[data-testid=type-relation-groups]"))');
  await page.evalJs(
    `document.querySelectorAll('[data-testid^="type-relations-"][data-testid$="-toggle"]').forEach((button) => button.click())`,
  );
}

async function assertPredicate(page: CdpPage, label: string): Promise<void> {
  const panel = `document.querySelector("[data-testid=type-relation-groups]")`;
  await page.waitFor(`${panel}?.textContent.includes(${JSON.stringify(`${label} · `)})`, 10_000).catch(async () => {
    assert.fail(
      `Expected ${label} in the relations panel. Actual: ${await page.evalJs<string>(`(${panel}?.textContent ?? "").slice(0, 900)`)}`,
    );
  });
}

async function assertCriterionTypePage(page: CdpPage, url: string, language: "en" | "ru"): Promise<void> {
  await openTypePage(page, url, language, "acceptance-criterion");
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role=dialog]"))`), false);
  assert.equal(
    await page.evalJs(`location.hash.includes("type=acceptance-criterion.list")`),
    true,
    "type page must be addressable by hash",
  );
  await page.waitFor(
    'Boolean(document.querySelector("[data-testid=type-schema-diagram] .diagram-mermaid-browser svg"))',
    35_000,
  );
  const { inverse, verify } = labels[language];
  await assertPredicate(page, inverse);
  const text = await page.evalJs<string>('document.querySelector("[data-testid=type-relation-groups]").textContent');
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
        await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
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
        await assertCriterionTypePage(page, server.url, language);

        const { check, verify } = labels[language];
        await openTypePage(page, server.url, language, "test-case");
        await assertPredicate(page, check);
        await assertPredicate(page, verify);
        assert.equal(await page.evalJs(`Boolean(document.querySelector("[role=dialog]"))`), false);
      } finally {
        await page.close();
        await server.stop();
      }
    },
  );
}
