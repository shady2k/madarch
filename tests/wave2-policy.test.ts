import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runG1G2 } from "../gates/g1-g2.ts";
import { runG6 } from "../gates/g6.ts";
import { runUiArchitectureFixtures } from "./ui-architecture.fixtures.ts";
import { assertPass, assertRule, copyBase, withTempDir } from "./harness.ts";

const UI = ["page-tabs", "disclosure", "dialog", "skeleton", "definition-list", "diagram-frame"];
const VIEWS = ["runs", "logs", "sources"];
const PACKAGES = [
  ...UI.map((slug) => [slug, "ui", "plugin-ui-"] as const),
  ...VIEWS.map((slug) => [slug, "view", "plugin-"] as const),
];
const APP = "apps/madarch/src/web.ts";
const SHEET = "plugins/ui/sheet/src/browser.tsx";
const DIALOG = "plugins/ui/dialog/src/browser.tsx";
const RADIX = 'import "@radix-ui/react-dialog";\n';
const read = (path: string) => readFileSync(path, "utf8");

const entries = Object.fromEntries(
  PACKAGES.map(([slug, kind, prefix]) => {
    const root = `plugins/${kind}/${slug}`;
    return [`@madarch/${prefix}${slug}`, root];
  }),
);

function passFiles(): Record<string, string> {
  const paths = Object.fromEntries(Object.entries(entries).map(([pkg, dir]) => [pkg, [`./${dir}/src/index.ts`]]));
  return {
    "tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", types: [], paths } }),
    ...Object.fromEntries(
      Object.values(entries).flatMap((dir) => [
        [`${dir}/package.json`, read(`${dir}/package.json`)],
        [
          `${dir}/src/index.ts`,
          read(`${dir}/src/index.ts`)
            .split("\n")
            .filter((line) => !line.startsWith("import "))
            .join("\n"),
        ],
      ]),
    ),
    [APP]: Object.keys(entries)
      .map((pkg) => `import "${pkg}";`)
      .join("\n"),
    [SHEET]: RADIX,
    [DIALOG]: RADIX,
  };
}

void test("application public entries and both Radix Dialog owners pass package boundaries", { timeout: 60000 }, () => {
  withTempDir(copyBase(passFiles()), (dir) => {
    assertPass(runG1G2(dir), "Wave 2 package policy");
    assertPass(runG6(dir, null), "Wave 2 dependency whitelist");
  });
});

void test(
  "Wave 2 rejects deep entries, neighboring UI imports, extra exports and dependencies",
  { timeout: 180000 },
  () => {
    const pageTabs = "plugins/ui/page-tabs/src/index.ts";
    const dialog = "plugins/ui/dialog/package.json";
    const good = passFiles();
    const importSibling = 'import "@madarch/plugin-ui-dialog";\n';
    const importDeep = 'import "@madarch/plugin-ui-dialog/src/index.ts";\n';
    const cases = [
      [DIALOG.replace("dialog/", "disclosure/"), RADIX, "G1/external-dep", 1],
      [pageTabs, importSibling + (good[pageTabs] ?? ""), "G1/package-boundary", 1],
      [APP, importDeep + (good[APP] ?? ""), "G2/no-deep-import", 1],
      [pageTabs, "export const extra = 1;\n" + (good[pageTabs] ?? ""), "G2/public-surface", 1],
    ] as const;
    for (const [file, content, rule, line] of cases) {
      withTempDir(copyBase({ ...good, [file]: content }), (dir) => {
        assertRule(runG1G2(dir), rule, file, line, "Wave 2 package policy");
      });
    }
    const extraDependency = good[dialog]?.replace('"react": "19.3.0"', '"react": "19.3.0", "zod": "4.6.7"') ?? "";
    withTempDir(copyBase({ ...good, [dialog]: extraDependency }), (dir) => {
      assertRule(runG6(dir, null), "G6/dep-whitelist", dialog, 1, "Dialog dependency whitelist");
    });
  },
);

void test("disclosure native controls are allowed only in their owner", () => {
  runUiArchitectureFixtures();
});
