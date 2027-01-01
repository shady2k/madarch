import assert from "node:assert/strict";
import { test } from "node:test";
import { selectScopedChecks } from "../scripts/check-scoped.ts";
import { CLI_SMOKE_FILES, listFastTestFiles } from "../scripts/run-fast-tests.ts";

void test("selectScopedChecks keeps heavy checks out when unrelated files change", () => {
  assert.deepEqual(selectScopedChecks(["README.md", "docs/notes.md", "tests/cli.test.ts"]), []);
});

void test("selectScopedChecks triggers test:pg only for plugins/storage/postgres/**", () => {
  assert.deepEqual(
    selectScopedChecks(["plugins/storage/postgres/src/index.ts"]).map((c) => c.id),
    ["test:pg"],
  );
  assert.deepEqual(selectScopedChecks(["plugins/storage/graph-memory/src/index.ts"]), []);
});

void test("selectScopedChecks triggers check:doop-screen only for plugins/page/** and plugins/ui/**", () => {
  assert.deepEqual(
    selectScopedChecks(["plugins/page/object/src/view.tsx"]).map((c) => c.id),
    ["check:doop-screen"],
  );
  assert.deepEqual(
    selectScopedChecks(["plugins/ui/button/src/browser.tsx"]).map((c) => c.id),
    ["check:doop-screen"],
  );
});

void test("selectScopedChecks triggers check:cli-smoke only for packages/cli/** and apps/madarch/**", () => {
  assert.deepEqual(
    selectScopedChecks(["packages/cli/src/index.ts"]).map((c) => c.id),
    ["check:cli-smoke"],
  );
  assert.deepEqual(
    selectScopedChecks(["apps/madarch/src/main.ts"]).map((c) => c.id),
    ["check:cli-smoke"],
  );
});

void test("selectScopedChecks returns all matching checks for mixed changes", () => {
  assert.deepEqual(
    selectScopedChecks([
      "plugins/storage/postgres/src/pool.ts",
      "plugins/ui/card/src/browser.tsx",
      "apps/madarch/src/client.ts",
    ]).map((c) => c.id),
    ["test:pg", "check:doop-screen", "check:cli-smoke"],
  );
  assert.deepEqual(
    selectScopedChecks(["plugins/storage/postgres/src/pool.ts", "apps/madarch/src/client.ts"], ["check:cli-smoke"]).map(
      (c) => c.id,
    ),
    ["check:cli-smoke"],
  );
  assert.deepEqual(selectScopedChecks(["README.md"], ["check:cli-smoke"]), []);
});

void test("fast test runner excludes CLI smoke files so bun run check stays scoped", () => {
  const files = listFastTestFiles();
  for (const smoke of CLI_SMOKE_FILES) {
    assert.ok(!files.includes(smoke), `${smoke} must only run via check:cli-smoke`);
  }
  assert.ok(files.includes("tests/app-registry-contract.test.ts"));
  assert.ok(files.some((file) => file.endsWith(".test.tsx")));
});
