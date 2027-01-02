import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const panel = '[data-testid="component-inspector"]';
const exists = `Boolean(document.querySelector(${JSON.stringify(panel)}))`;
const toggle = `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: "I", code: "KeyI", altKey: true, shiftKey: true })}))`;

const fixtureMarkup = [
  '<span data-ui-inspect="fixture.compound" data-ui-inspect-props=\'{"size":"sm"}\' style="display:contents">',
  '<span style="position:absolute;left:0;top:0;width:80px;height:40px;background:rgb(17,17,17)"></span>',
  '<span style="position:absolute;left:100px;top:0;width:60px;height:30px;background:rgb(34,34,34)"></span>',
  '<span style="position:absolute;left:300px;top:0;width:200px;height:30px;visibility:hidden">Hidden words must not count</span>',
  '<span style="position:absolute;left:0;top:80px;width:50px;height:20px;visibility:hidden">',
  '<span style="display:block;width:50px;height:20px;visibility:visible;background:rgb(51,51,51)"></span>',
  "</span>",
  "</span>",
].join("");

async function addFixture(page: CdpPage) {
  await page.evalJs(`(() => {
    const host = document.createElement('div');
    host.id = 'geometry-fixture';
    host.style.cssText = 'position:fixed;left:40px;top:40px;width:200px;height:120px;z-index:68';
    host.innerHTML = ${JSON.stringify(fixtureMarkup)};
    document.body.append(host);
  })()`);
}

async function trackMarkerQueries(page: CdpPage) {
  await page.evalJs(`(() => {
    const original = Document.prototype.querySelectorAll;
    window.__inspectorQueries = 0;
    Document.prototype.querySelectorAll = function (selector, ...args) {
      if (selector === '[data-ui-inspect]') window.__inspectorQueries += 1;
      return original.call(this, selector, ...args);
    };
  })()`);
}

async function hoverFixture(page: CdpPage) {
  const reuseQueries = await page.evalJs<number>(`(() => {
    const fire = (x, y) =>
      document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
    window.__inspectorQueries = 0;
    fire(80, 60);
    window.__inspectorQueries = 0;
    fire(170, 55);
    fire(60, 130);
    fire(80, 60);
    return window.__inspectorQueries;
  })()`);
  assert.equal(reuseQueries, 0);
  const label = `document.querySelector('[data-testid="component-inspector-label"]')?.textContent ?? ''`;
  await page.waitFor(`${label}.includes('fixture.compound · 160 × 100 px')`);
  assert.match(await page.evalJs<string>(label), /^fixture\.compound · 160 × 100 px$/);
}

async function geometryScenario(page: CdpPage, url: string) {
  await page.setViewport(1440, 850);
  await page.navigate(url);
  await page.waitFor("Boolean(document.querySelector('[data-ui-inspect]'))");
  await addFixture(page);
  await page.evalJs(toggle);
  await page.waitFor(exists);
  await page.evalJs(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
  );
  await trackMarkerQueries(page);
  await hoverFixture(page);
  await page.evalJs(
    `document.elementFromPoint(80, 60).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 }))`,
  );
  await page.waitFor(
    `document.querySelector('[data-testid="component-inspector"] h3')?.textContent?.trim() === 'fixture.compound'`,
  );
  const active = await page.evalJs<Record<string, string> | null>(`(() => {
    const el = document.querySelector('[data-testid="component-inspector-outline"][data-state="active"]');
    return el ? {
      x: el.getAttribute('x') ?? '',
      y: el.getAttribute('y') ?? '',
      width: el.getAttribute('width') ?? '',
      height: el.getAttribute('height') ?? '',
    } : null;
  })()`);
  assert.deepEqual(active, { x: "40", y: "40", width: "160", height: "100" });
}

void test(
  "component inspector geometry covers visible branches, ignores hidden text and reuses snapshot on hover",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, { name: "Geometry fixture" });
      const page = await launchCdpPage();
      try {
        await geometryScenario(page, server.url);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
