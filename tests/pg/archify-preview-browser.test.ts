import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer } from "../ui-browser-cdp.test.ts";
import { buildErdDocument } from "../../plugins/renderer/archify/src/document.ts";
import { PG_URL } from "./pg-helpers.ts";

const VIEWPORTS = [
  [1440, 900],
  [390, 844],
] as const;

async function checkPreview(server: Awaited<ReturnType<typeof startBrowserServer>>): Promise<void> {
  const source = JSON.stringify(
    buildErdDocument(
      {
        title: "Заказы",
        entities: ["orders", "customers"].map((id) => ({
          id,
          label: id,
          attributes: [{ name: "id", type: "bigint" }],
        })),
        relationships: [
          { from: "orders", to: "customers", label: "fk", fromCardinality: "many", toCardinality: "one" },
        ],
      },
      "ru",
    ),
  );
  const preview = await server.invoke("archify.preview", { source });
  assert.match(String(preview.html), /<svg[\s>]/);
  await server.invoke("diagram.create", {
    requestId: "r-archify",
    id: "dgm-archify",
    title: "Заказы",
    format: "archify",
    content: source,
  });
  const css = await fetch(`${server.url}/web.css`);
  assert.match(css.headers.get("content-type") ?? "", /^text\/css/);
}

async function signInRussian(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string): Promise<void> {
  assert.equal(await page.evalJs<number>("1 + 1"), 2);
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  assert.equal(
    await page.evalJs<number>(
      `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
    ),
    204,
  );
  await page.evalJs(`localStorage.setItem("madarch.language", "ru")`);
}

const SCHEMA = `document.querySelector('[data-testid="type-schema-diagram"]')`;

async function selectRepositoryArchify(page: Awaited<ReturnType<typeof launchCdpPage>>, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(`${url}/?ui=ru#catalog?type=repository.list`);
  const engine = `[...${SCHEMA}.querySelectorAll('[data-testid="diagram-engine-switch"] button')].find(button => button.textContent.trim() === 'Archify')`;
  await page.waitFor(SCHEMA, 30_000);
  await page.waitFor(`(() => { const button = ${engine}; if (!button) return false; button.click(); return true; })()`);
}

async function checkRepositorySchema(page: Awaited<ReturnType<typeof launchCdpPage>>): Promise<void> {
  const rendered = `querySelector('iframe[title="Archify"]')?.srcdoc`;
  const dialog = `document.querySelector('[role="dialog"]')`;
  for (const [width, height] of VIEWPORTS) {
    await page.setViewport(width, height);
    await page.evalJs(`document.documentElement.dataset.theme = 'dark'`);
    await page.waitFor(`${SCHEMA}?.${rendered}?.includes('<svg') && ${SCHEMA}.${rendered}.includes('Репозитории')`);
    if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
      await page.evalJs(`${SCHEMA}.scrollIntoView({block: 'center'})`);
      await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/archify-repository-${String(width)}.png`);
    }
    await page.evalJs(`(() => {
      window.archifyFullscreenLoaded = false;
      const onLoad = (event) => {
        if (!event.target.matches?.('[role="dialog"] iframe[title="Archify"]')) return;
        document.removeEventListener('load', onLoad, true);
        window.archifyFullscreenLoaded = true;
      };
      document.addEventListener('load', onLoad, true);
      ${SCHEMA}.querySelector('[data-testid="diagram-fullscreen-trigger"]').click();
    })()`);
    await page.waitFor(`window.archifyFullscreenLoaded && ${dialog}?.${rendered}?.includes('<svg')`);
    if (process.env.MADARCH_TEST_SCREENSHOT_DIR) {
      await page.screenshot(`${process.env.MADARCH_TEST_SCREENSHOT_DIR}/archify-repository-full-${String(width)}.png`);
    }
    await page.evalJs(`${dialog}.querySelector('button[aria-label="Закрыть диаграмму"]').click()`);
    await page.waitFor(`!${dialog}`);
  }
}

void test(
  "Archify renders the repository type schema in the catalog and fullscreen",
  { timeout: 110_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await server.invoke("workspace.create", {
        name: "Archify Preview",
        template: "product-management",
        contentLanguage: "ru",
      });
      await checkPreview(server);
      const page = await launchCdpPage();
      try {
        await signInRussian(page, server.url);
        await selectRepositoryArchify(page, server.url);
        await checkRepositorySchema(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
