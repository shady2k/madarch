import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const fields = {
  language: "TypeScript",
  lines: 42,
  bytes: 740,
  form: "source",
  languages: ["TypeScript", "JavaScript"],
};
const labels = {
  en: ["Language", "Lines", "Size (bytes)", "Form", "Languages"],
  ru: ["Язык", "Строки", "Размер (байт)", "Форма", "Языки"],
};

function entityId(result: Record<string, unknown>): string {
  const id = ((result.value as { entity?: unknown } | undefined)?.entity as { id?: string } | undefined)?.id;
  assert.ok(id);
  return id;
}

void test(
  "a file displays its declared fields in the standard card in English and Russian",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await server.invoke("workspace.create", {
        name: "File card fixture",
        template: "product-management",
        plugins: ["file", "repository"],
      });
      const ownerId = entityId(await server.invoke("repository.create", { requestId: "repo", name: "fixture" }));
      const id = entityId(
        await server.invoke("file.create", { requestId: "file", ownerId, path: "src/demo.ts", ...fields }),
      );
      const page = await launchCdpPage();
      try {
        const url = `${server.url}/#collection/file.list/${id}`;
        await page.navigate(url);
        await page.waitFor('document.querySelector(".ui-object-page h1")');
        for (const [lang, expected] of Object.entries(labels)) await verifyFields(page, lang, expected);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);

async function verifyFields(page: CdpPage, lang: string, labels: readonly string[]) {
  await page.evalJs(`if (document.documentElement.lang !== ${JSON.stringify(lang)}) {
    localStorage.setItem("madarch.language", ${JSON.stringify(lang)}); location.reload();
  }`);
  await page.waitFor(
    `document.documentElement?.lang === ${JSON.stringify(lang)} && Boolean(document.querySelector(".ui-object-page h1"))`,
  );
  await page.waitFor(
    `Array.from(document.querySelectorAll(".ui-object-page dt"), e => e.textContent).includes(${JSON.stringify(labels[0])})`,
  );
  const actual = await page.evalJs<string[]>(
    `Array.from(document.querySelectorAll(".ui-object-page dt"), e => e.textContent.trim())`,
  );
  for (const label of labels) assert.ok(actual.includes(label), `${lang}: missing ${label}`);
  const values = await page.evalJs<string>(`document.querySelector(".ui-object-page")?.textContent ?? ""`);
  assert.match(values, /TypeScript, JavaScript/);
  const technical = await page.evalJs<string>(`document.querySelector(".ui-object-page pre")?.textContent ?? ""`);
  for (const key of Object.keys(fields)) assert.ok(!technical.includes(`"${key}"`), `${lang}: technical ${key}`);
}
