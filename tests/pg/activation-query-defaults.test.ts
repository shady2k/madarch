import assert from "node:assert/strict";
import { test } from "node:test";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

type Query = { readonly id: string; readonly sourceOperation: string; readonly requiredParentRelation?: string };

void test(
  "enabling a type in the active workspace initializes its root query before returning",
  { timeout: 40_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    const queries = async () => {
      const result = await server.invoke("data-query.list", { limit: 200 });
      return (result.items as readonly Query[]).filter((query) => !query.requiredParentRelation);
    };
    try {
      await server.invoke("workspace.create", {
        name: "Research workspace",
        plugins: ["idea", "data-query", "saved-view"],
      });
      const before = await queries();
      const idea = before.find((query) => query.sourceOperation === "idea.list");
      assert.ok(idea);
      assert.ok(!before.some((query) => query.sourceOperation === "research.list"));

      await server.invoke("workspace.update-plugins", { enable: ["research"] });
      await server.invoke("research.list", {});
      const after = await queries();
      assert.equal(after.find((query) => query.sourceOperation === "idea.list")?.id, idea.id);
      assert.ok(
        after.some((query) => query.sourceOperation === "research.list"),
        "Research must have a root query",
      );
    } finally {
      await server.stop();
    }
  },
);
