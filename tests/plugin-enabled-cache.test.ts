import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedEnabledPlugins } from "../apps/madarch/src/plugin-enabled-cache.ts";

void test("caches enabled plugin sets per workspace until host state changes", () => {
  let reads = 0;
  let invalidate: (() => void) | undefined;
  const lookup = (workspaceId: string) => {
    reads += 1;
    return new Set([`${workspaceId}.plugin`]);
  };
  const { enabled } = cachedEnabledPlugins(lookup, (listener) => {
    invalidate = listener;
    return () => {};
  });

  const first = enabled("space");
  assert.ok(first?.has("space.plugin"));
  assert.equal(enabled("space"), first);
  assert.equal(reads, 1);

  assert.ok(enabled("other")?.has("other.plugin"));
  assert.equal(reads, 2);
  assert.equal(enabled("space"), first);
  assert.equal(reads, 2);

  assert.ok(invalidate);
  invalidate();
  assert.ok(enabled("space")?.has("space.plugin"));
  assert.equal(reads, 3);
});

void test("caches missing workspace results until host state changes", () => {
  let reads = 0;
  let invalidate: (() => void) | undefined;
  const { enabled } = cachedEnabledPlugins(
    () => {
      reads += 1;
      return undefined;
    },
    (listener) => {
      invalidate = listener;
      return () => {};
    },
  );

  assert.equal(enabled("missing"), undefined);
  assert.equal(enabled("missing"), undefined);
  assert.equal(reads, 1);
  assert.ok(invalidate);
  invalidate();
  assert.equal(enabled("missing"), undefined);
  assert.equal(reads, 2);
});
