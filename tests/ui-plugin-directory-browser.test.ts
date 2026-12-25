import assert from "node:assert/strict";
import { test } from "bun:test";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import { createThemeCssProvider } from "../plugins/interface/web/src/theme-assets.ts";
import { launchCdpPage } from "./ui-browser-cdp.test.ts";

const themePath = "plugins/ui/theme-default/src/styles";
const fixturePath = "tests/fixtures/plugin-directory/browser.tsx";

async function startFixture() {
  const styles = ["index.css", "fonts.css", "tokens.css", "charts.css"];
  const [css, ...partials] = await Promise.all(styles.map((file) => Bun.file(`${themePath}/${file}`).text()));
  if (!css) throw new Error("Missing UI Kit theme");
  const theme: UiModule = {
    slot: "theme",
    version: "1.0.0",
    themeId: "fixture",
    css,
    stylesheets: Object.fromEntries(partials.map((text, idx) => [`./${styles[idx + 1] ?? ""}`, text])),
  };
  const bundle = await Bun.build({ entrypoints: [fixturePath], target: "browser" });
  const js = bundle.outputs[0];
  assert.ok(bundle.success && js, bundle.logs.map((log) => log.message).join("\n"));
  const themeCss = await createThemeCssProvider(
    () => [theme],
    async () => [await js.text()],
  )();
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><script type="module" src="/fixture.js"></script><body></body>',
        { headers: { "Content-Type": "text/html" } },
      ),
      "/style.css": new Response(themeCss),
      "/fixture.js": new Response(js, { headers: { "Content-Type": "application/javascript" } }),
    },
  });
}

const records = "document.querySelector('a[href=\"#records\"]')";
const about = "document.querySelector('a[href=\"#about\"]')";
const toggle = 'document.querySelector(\'[role="switch"][aria-label="Sample type"]\')';

async function verifySwitch(page: Awaited<ReturnType<typeof launchCdpPage>>) {
  const point = await page.evalJs<{ x: number; y: number }>(`(() => {
    const { x, y, width, height } = (${toggle}).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await page.clickPoint(point.x, point.y);
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Disable')`);
  await page.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Disable').click()`);
  await page.waitFor(`(${toggle}).getAttribute('aria-busy') === 'true'`);
}

for (const width of [1440, 390]) {
  test(`directory fits ${String(width)}px and keeps navigation and switch separate`, async () => {
    const fixture = await startFixture();
    try {
      const page = await launchCdpPage();
      try {
        await page.setViewport(width, 850);
        await page.navigate(fixture.url.href);
        await page.waitFor(`Boolean(${toggle})`);
        assert.equal(await page.evalJs("innerWidth"), width);
        assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(
          await page.evalJs(`getComputedStyle((${records}).closest('li')).gridTemplateColumns.split(' ').length`),
          width > 700 ? 6 : 3,
        );
        assert.equal(
          await page.evalJs(`(() => {
            const row = (${records}).closest('li');
            const switchRect = row.querySelector('[role="switch"]').getBoundingClientRect();
            const chevronRect = row.querySelector('[data-testid="plugin-row-chevron"]').getBoundingClientRect();
            return chevronRect.left >= switchRect.right;
          })()`),
          true,
        );
        await page.evalJs(`(${records}).click()`);
        assert.equal(await page.evalJs("location.hash"), "#records");
        await page.evalJs(`(${about}).click()`);
        assert.equal(await page.evalJs("location.hash"), "#about");
        await verifySwitch(page);
      } finally {
        await page.close();
      }
    } finally {
      await fixture.stop(true);
    }
  }, 15_000);
}
