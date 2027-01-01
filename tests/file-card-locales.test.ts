import { defineEntityTestOperation, entityWriteReply } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const fields = {
  language: "TypeScript",
  lines: 42,
  bytes: 740,
  form: "source",
  languages: ["TypeScript", "JavaScript"],
  mode: "100644",
  blob: "43c994c000000000000000000000000000000000",
};
const labels = {
  en: ["Language", "Lines", "Size (bytes)", "Form", "Languages"],
  ru: ["Язык", "Строки", "Размер (байт)", "Форма", "Языки"],
};
const technicalLabels = {
  en: ["Mode", "Blob"],
  ru: ["Режим", "Хэш содержимого"],
};

const fileCreate = defineEntityTestOperation("file.create", entityWriteReply);

void test(
  "a file displays its declared fields in the standard card in English and Russian",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await browserWorkspaceCalls(server)(ops.create, {
        name: "File card fixture",
        template: "product-management",
        plugins: ["file", "repository"],
      });
      const repo = await browserWorkspaceCalls(server)(ops.repository.create, { requestId: "repo", name: "fixture" });
      const file = await browserWorkspaceCalls(server)(fileCreate, {
        requestId: "file",
        ownerId: repo.value.entity.id,
        path: "src/demo.ts",
        ...fields,
      });
      const id = file.value.entity.id;
      assert.ok(id);
      const page = await launchCdpPage();
      try {
        const url = `${server.url}/#collection/file.list/${id}`;
        await page.navigate(url);
        await page.waitFor('document.querySelector(".ui-object-page h1")');
        for (const [lang, expected] of Object.entries(labels)) {
          await verifyFields(page, lang, expected, technicalLabels[lang as keyof typeof technicalLabels]);
        }
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);

async function verifyFields(
  page: CdpPage,
  lang: string,
  labels: readonly string[],
  expectedTechnical: readonly string[],
) {
  await page.evalJs(`if (document.documentElement.lang !== ${JSON.stringify(lang)}) {
    localStorage.setItem("madarch.language", ${JSON.stringify(lang)}); location.reload();
  }`);
  await page.waitFor(
    `document.documentElement?.lang === ${JSON.stringify(lang)} && Boolean(document.querySelector(".ui-object-page h1"))`,
  );
  await page.waitFor(
    `Array.from(document.querySelectorAll(".ui-object-page dt"), e => (e.querySelector(".field-heading-label") ?? e).textContent.trim()).includes(${JSON.stringify(labels[0])})`,
  );
  const actualPrimary = await page.evalJs<string[]>(
    `Array.from(document.querySelectorAll('.ui-object-page dt'), e => e.closest('[data-region="technical-properties"]') ? null : (e.querySelector(".field-heading-label") ?? e).textContent.trim()).filter(Boolean)`,
  );
  for (const label of labels) assert.ok(actualPrimary.includes(label), `${lang}: missing primary ${label}`);
  const actualTechnical = await page.evalJs<string[]>(
    `Array.from(document.querySelectorAll('.ui-object-page [data-region="technical-properties"] dt'), e => (e.querySelector(".field-heading-label") ?? e).textContent.trim())`,
  );
  for (const label of expectedTechnical) {
    assert.ok(actualTechnical.includes(label), `${lang}: missing technical ${label}`);
    assert.ok(!actualPrimary.includes(label), `${lang}: technical ${label} leaked to primary`);
  }
  const technicalOpen = await page.evalJs<boolean>(
    `Boolean(document.querySelector('.ui-object-page [data-region="technical-properties"] details')?.open)`,
  );
  assert.equal(technicalOpen, false, `${lang}: technical properties must start collapsed`);
  const values = await page.evalJs<string>(`document.querySelector(".ui-object-page")?.textContent ?? ""`);
  assert.match(values, /TypeScript, JavaScript/);
  const technical = await page.evalJs<string>(`document.querySelector(".ui-object-page pre")?.textContent ?? ""`);
  for (const key of Object.keys(fields)) assert.ok(!technical.includes(`"${key}"`), `${lang}: technical ${key}`);
}
