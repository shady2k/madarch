import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import { defineEntityTestOperation, entityTestOperations } from "../../test-support/entity-test-operations.ts";
import { z } from "zod";
import assert from "node:assert/strict";
import { test } from "node:test";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const dataQueries = defineEntityTestOperation(
  ops.dataQuery.list.name,
  z.object({
    items: z.array(
      z.object({ id: z.string(), sourceOperation: z.string(), requiredParentRelation: z.string().nullish() }),
    ),
  }),
);
const ideaList = entityTestOperations("idea").list;
const researchList = entityTestOperations("research").list;

void test(
  "enabling a type in the active workspace initializes its root query before returning",
  { timeout: 40_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    const call = browserWorkspaceCalls(server);
    const queries = async () => {
      const result = await call(dataQueries, { limit: 200 });
      return result.items.filter((query) => !query.requiredParentRelation);
    };
    try {
      await call(ops.create, {
        name: "Research workspace",
        plugins: ["idea", "data-query", "saved-view"],
      });
      const before = await queries();
      const idea = before.find((query) => query.sourceOperation === ideaList.name);
      assert.ok(idea);
      assert.ok(!before.some((query) => query.sourceOperation === researchList.name));

      await call(ops.updatePlugins, { enable: ["research"] });
      await call(researchList, {});
      const after = await queries();
      assert.equal(after.find((query) => query.sourceOperation === ideaList.name)?.id, idea.id);
      assert.ok(
        after.some((query) => query.sourceOperation === researchList.name),
        "Research must have a root query",
      );
    } finally {
      await server.stop();
    }
  },
);
