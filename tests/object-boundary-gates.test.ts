import { expect, test } from "bun:test";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { runUiArchitecture } from "../gates/ui-architecture.ts";
import { runUiImportBoundary } from "../gates/ui-import-boundary.ts";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";

function withTempRepo<T>(files: Readonly<Record<string, string>>, run: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-obj-bound-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

interface DcRule {
  readonly name: string;
  readonly from: { readonly path?: string };
  readonly to: { readonly pathNot?: string };
}

const matchesPattern = (pattern: string | undefined, value: string) => new RegExp(pattern ?? "^$").test(value);

test("dependency-cruiser allows contract-object only in plugins/page/object, not sibling plugins", () => {
  const req = createRequire(import.meta.url);
  const dc = req("../.dependency-cruiser.cjs") as { readonly forbidden: readonly DcRule[] };
  const viewRule = dc.forbidden.find((r) => r.name === "ui-view-boundary");
  const pageRule = dc.forbidden.find((r) => r.name === "page-object-boundary");
  expect(matchesPattern(viewRule?.from.path, "plugins/view/home/src/browser.tsx")).toBe(true);
  expect(matchesPattern(viewRule?.to.pathNot, "packages/contracts/object/src/index.ts")).toBe(false);
  expect(matchesPattern(pageRule?.from.path, "plugins/page/object/src/model.ts")).toBe(true);
  expect(matchesPattern(pageRule?.to.pathNot, "packages/contracts/object/src/index.ts")).toBe(true);
});

test("negative boundary checks: raw UI element, ui-primitives bypass, and renderer page registration", () => {
  const rawUi = withTempRepo(
    { "plugins/page/object/src/bad.tsx": `export default () => <button type="button">Raw</button>;\n` },
    runUiArchitecture,
  );
  expect(rawUi.some((v) => v.rule === "ui-arch/raw-ui-element")).toBe(true);
  const prim = withTempRepo(
    { "plugins/page/object/src/bad.ts": `import { x } from "@madarch/ui-primitives";\nexport const y = x;\n` },
    runUiImportBoundary,
  );
  expect(prim.some((v) => v.rule === "ui-arch/import-boundary")).toBe(true);
  const rendererPage = withTempRepo(
    {
      "plugins/renderer/markdown/src/bad.ts": `import { uiPlugin } from "@madarch/contract-ui";\nexport const p = uiPlugin({ name: "r", version: "1.0.0" }, [{ slot: "page", version: "1.0.0", pageId: "x", page: { id: "x", title: "X" } }]);\n`,
    },
    runUiKitReuse,
  );
  expect(rendererPage.some((v) => v.rule === "ui-arch/unapproved-ui-plugin")).toBe(true);
});
