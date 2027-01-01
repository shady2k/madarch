import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

void test("renders the Russian plugin directory and themed catalog schema", { timeout: 120_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  try {
    await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
      name: "Проверка каталога",
      template: "product-management",
    });
    const page = await launchCdpPage();
    try {
      await page.navigate(`${server.url}/health`);
      const login = await page.evalJs<number>(
        `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
      );
      assert.equal(login, 204);
      await page.evalJs('localStorage.setItem("madarch.language", "ru")');
      await page.setViewport(390, 844);
      await page.navigate(`${server.url}/?ui=ru#settings?section=plugins`);
      await page.waitFor("document.body.innerText.includes('Критерии приёмки')", 40_000);
      assert.ok(!(await page.evalJs<boolean>("document.body.innerText.includes('Acceptance Criterion Entity')")));
      await page.navigate(`${server.url}/?ui=ru#catalog?view=schema`);
      await page.waitFor(
        `(() => {
        const frame = document.querySelector('[data-testid="catalog-dependency-diagram"]');
        if (!frame || !/област/.test(frame.innerText)) return false;
        return [...frame.querySelectorAll('*')].some((host) => {
          const root = host.shadowRoot;
          const node = root?.querySelector('[data-likec4-color]');
          const attribution = root?.querySelector('.react-flow__attribution');
          if (!node || !attribution) return false;
          const color = getComputedStyle(node).getPropertyValue('--likec4-palette-fill').trim();
          const expected = getComputedStyle(node).getPropertyValue('--surface-active').trim();
          return expected && color === expected && getComputedStyle(attribution).display === 'none';
        });
      })()`,
        40_000,
      );
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
});
