import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runI18n } from "../gates/i18n.ts";

function scan(source: string, en = { title: "Title" }, ru = { title: "Заголовок" }) {
  const root = mkdtempSync(join(tmpdir(), "madarch-i18n-"));
  try {
    const dir = join(root, "plugins/preset/example");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "locales"));
    writeFileSync(join(dir, "src/browser.tsx"), source);
    writeFileSync(join(dir, "locales/en.json"), JSON.stringify(en));
    writeFileSync(join(dir, "locales/ru.json"), JSON.stringify(ru));
    return runI18n(root).map(({ rule }) => rule);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts paired dictionaries and rejects missing translations or dynamic keys", () => {
  expect(scan('const title = t("title");')).toEqual([]);
  expect(scan('const title = t("unknown");')).toEqual(["i18n/missing-key", "i18n/missing-key"]);
  expect(scan("const title = t(dynamic);")).toEqual(["i18n/unreadable-call"]);
});

test("accepts translated presentation and rejects hardcoded preset and JSX text", () => {
  expect(scan('const TITLE = t("title"); const x = <input title={t("title")} />;')).toEqual([]);
  const violations = scan(
    'const TITLE = "Система управления продуктом"; const x = <p title="X" aria-label="Y"><input placeholder="Z" />Raw</p>;',
  );
  expect(violations).toEqual(Array<string>(5).fill("i18n/hardcoded"));
});

test("fails when the scan finds no plugin source", () => {
  const root = mkdtempSync(join(tmpdir(), "madarch-i18n-empty-"));
  try {
    expect(runI18n(root).map(({ rule }) => rule)).toEqual(["i18n/empty-scan"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
