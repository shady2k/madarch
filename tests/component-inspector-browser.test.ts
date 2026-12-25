import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const panel = '[data-testid="component-inspector"]';
const exists = `Boolean(document.querySelector(${JSON.stringify(panel)}))`;
const key = (key: string, init: Record<string, unknown> = {}) =>
  `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, ...init })}))`;
const toggle = key("I", { code: "KeyI", altKey: true, shiftKey: true });
const button = (label: string, scope = "body") =>
  `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)} )].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;

interface HoverTarget {
  readonly x: number;
  readonly y: number;
  readonly id: string;
}

async function findHoverTarget(page: CdpPage): Promise<HoverTarget> {
  const target = await page.evalJs<HoverTarget | null>(`(() => {
    const inPanel = (el) => Boolean(el.closest('[data-testid="component-inspector"]'));
    const markers = [...document.querySelectorAll('[data-ui-inspect]')].filter((el) => !inPanel(el));
    const leaf = markers.filter((el) => !markers.some((other) => other !== el && el.contains(other)));
    const counts = new Map();
    for (const marker of markers) {
      const id = marker.getAttribute('data-ui-inspect') ?? '';
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const marker of leaf) {
      const id = marker.getAttribute('data-ui-inspect') ?? '';
      if (!id || counts.get(id) !== 1) continue;
      for (const el of [marker, ...marker.querySelectorAll('*')]) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        if (x < 12 || y < 12 || x > innerWidth - 12 || y > innerHeight - 12) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || inPanel(hit) || hit.closest('[data-ui-inspect]') !== marker) continue;
        return { x, y, id };
      }
    }
    return null;
  })()`);
  assert.ok(target, "expected a visible leaf component to inspect");
  return target;
}

async function hoverAndPick(page: CdpPage) {
  const target = await findHoverTarget(page);
  const point = { clientX: target.x, clientY: target.y };
  await page.evalJs(
    `document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', ...${JSON.stringify(point)} }))`,
  );
  const labelText = `document.querySelector('[data-testid="component-inspector-label"]')?.textContent ?? ''`;
  await page.waitFor(`${labelText}.includes(${JSON.stringify(target.id)})`);
  assert.match(await page.evalJs<string>(labelText), / · .* px$/);
  await page.evalJs(
    `document.elementFromPoint(${String(target.x)}, ${String(target.y)}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${JSON.stringify(point)} }))`,
  );
  await page.waitFor(
    `document.querySelector('[data-testid="component-inspector"] h3')?.textContent?.trim() === ${JSON.stringify(target.id)}`,
  );
}

async function desktop(page: CdpPage, url: string) {
  await page.setViewport(1440, 850);
  await page.navigate(url);
  await page.waitFor("Boolean(document.querySelector('[data-ui-inspect]'))");
  await page.evalJs(toggle);
  await page.waitFor(exists);
  await hoverAndPick(page);
  assert.equal(
    await page.evalJs(
      `getComputedStyle(document.querySelector('[data-testid="component-inspector-columns"]')).gridTemplateColumns.split(' ').length`,
    ),
    3,
  );
  const copy = await page.evalJs<string>(`document.querySelector('${panel} pre').textContent`);
  assert.match(copy, /madarch · .* · 1440 × 850/);
  assert.match(copy, /Path: ui\./);
  assert.doesNotMatch(copy, /Private record text 5489/);
  await page.evalJs(`(${button("All outlines", panel)}).click()`);
  await page.waitFor(`document.querySelectorAll('[data-testid="component-inspector-outline"]').length > 1`);
  await page.evalJs(key("Escape"));
  await page.waitFor(`!${exists}`);
  await page.evalJs(toggle);
  await page.waitFor(exists);
  await page.evalJs(toggle);
  await page.waitFor(`!${exists}`);
}

async function mobile(page: CdpPage) {
  await page.setViewport(390, 850);
  await page.evalJs(key("k", { ctrlKey: true }));
  await page.waitFor(`Boolean(${button("Component inspector")})`);
  await page.evalJs(`(${button("Component inspector")}).click()`);
  await page.waitFor(exists);
  const mobileLabel = await page.evalJs<string>(
    `document.querySelector('[data-testid="component-inspector-label"]')?.textContent ?? ''`,
  );
  assert.ok(mobileLabel);
  assert.doesNotMatch(mobileLabel, / · /);
  assert.equal(
    await page.evalJs(
      `getComputedStyle(document.querySelector('[data-testid="component-inspector-columns"]')).gridTemplateColumns.split(' ').length`,
    ),
    1,
  );
  await page.evalJs(`document.querySelector('${panel} [data-tab-id="description"]').click()`);
  await page.waitFor(`document.querySelector('${panel} pre').getBoundingClientRect().width > 0`);
  await page.evalJs(`(${button("Exit", panel)}).click()`);
  await page.waitFor(`!${exists}`);
}

void test(
  "optional UI Kit inspector supports desktop, mobile and private discussion cards",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await server.invoke("workspace.create", { name: "Private record text 5489" });
      const page = await launchCdpPage();
      try {
        await desktop(page, server.url);
        await mobile(page);
        await server.invoke("workspace.update-plugins", { disable: ["component-inspector"] });
        await page.navigate(server.url);
        await page.waitFor("Boolean(document.querySelector('[data-testid=ui-shell]'))");
        await page.evalJs(toggle);
        await page.evalJs(key("k", { ctrlKey: true }));
        assert.equal(
          await page.evalJs(
            `${exists} || Boolean(${button("Component inspector")}) || Boolean(document.querySelector('[data-ui-inspect]'))`,
          ),
          false,
        );
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
