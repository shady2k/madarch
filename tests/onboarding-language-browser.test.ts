import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const source = '[data-testid="onboarding-content-language"]';

async function checkLayout(page: CdpPage, width: number): Promise<void> {
  const forms = await page.evalJs<
    { gaps: number[]; fits: boolean }[]
  >(`[...document.querySelectorAll('${source}')].map((el) => {
    const fields = [...el.closest('form').children].map((field) => field.getBoundingClientRect());
    return {
      gaps: fields.slice(1).map((r, i) => Math.round(r.top - fields[i].bottom)),
      fits: fields.every((r) => r.left >= 0 && r.right <= innerWidth),
    };
  })`);
  assert.equal(forms.length, 2, `both creation forms at ${String(width)}px`);
  for (const form of forms) {
    assert.ok(form.fits, `form fits ${String(width)}px`);
    assert.ok(form.gaps.length > 0);
    assert.ok(
      form.gaps.every((gap) => gap === 16),
      `expected 16px gaps, got ${form.gaps.join(", ")}`,
    );
  }
}

async function checkOnboarding(page: CdpPage, url: string): Promise<void> {
  await page.navigate(url);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
  await page.navigate(url);
  await page.waitFor(`document.querySelectorAll('${source}').length === 2`);
  const labels = () =>
    page.evalJs<string[]>(`[...document.querySelectorAll('${source}')].map((el) => el.getAttribute('aria-label'))`);
  assert.deepEqual(await labels(), [
    "На каком языке будете писать?: русский",
    "На каком языке будете писать?: русский",
  ]);
  for (const width of [390, 1280]) {
    await page.setViewport(width, 900);
    await checkLayout(page, width);
  }
}

async function submitTemplateInEnglish(page: CdpPage): Promise<void> {
  const trigger = `document.querySelectorAll('${source}')[0]`;
  await page.evalJs(`${trigger}.focus()`);
  await page.pressKey("Enter");
  const english = '[data-testid="onboarding-content-language-en"]';
  await page.waitFor(`document.querySelector('${english}')`);
  await page.evalJs(`document.querySelector('${english}').click()`);
  await page.waitFor(`${trigger}.getAttribute('aria-label').endsWith('английский')`);
  const form = `${trigger}.closest('form')`;
  await page.evalJs(`${form}.querySelector('[aria-pressed="false"]').click()`);
  await page.waitFor(`${form}.querySelector('[aria-pressed="true"]')`);
  await page.evalJs(`${form}.querySelector('[type="submit"]').click()`);
  await page.waitFor(`!document.querySelector('${source}')`);
}

void test(
  "onboarding uses the UI language and persists the selected translation through workspace creation",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      const page = await launchCdpPage();
      try {
        await checkOnboarding(page, server.url);
        await submitTemplateInEnglish(page);
        const current = defineEntityTestOperation(
          "workspace.current",
          z.object({
            workspace: z.object({
              contentLanguage: z.string(),
              translationLanguages: z.array(z.string()),
            }),
          }),
        );
        const { workspace } = await browserWorkspaceCalls(server)(current, {});
        assert.equal(workspace.contentLanguage, "en");
        assert.deepEqual(workspace.translationLanguages, ["ru"]);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
