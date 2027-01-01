import { entityTestOperations } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { RowsResult, ViewSpec } from "../packages/contracts/object/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { translateOperations } from "../plugins/interface/web/src/translate-operations.ts";
import { loadObjectModel } from "../plugins/page/object/src/model.ts";
import { bootEnv, createNode } from "./collection-query-harness.ts";

async function verifyLaterRow(
  env: Awaited<ReturnType<typeof bootEnv>>,
  op: string,
  id: string,
  last: { id: string; name: string },
) {
  const matched: RowsResult = await env.call<RowsResult>(op, { id, search: last.name });
  assert.equal(matched.total, 1);
  assert.equal(matched.rows[0]?.["id"], last.id);

  const filtered: RowsResult = await env.call<RowsResult>(op, {
    id,
    settings: { filter: { op: "eq", field: "name", value: last.name } },
  });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.rows[0]?.["id"], last.id);

  const sorted = await env.call<RowsResult>(op, {
    id,
    limit: 1,
    settings: { sort: { field: "default_branch", direction: "desc" } },
  });
  assert.equal(sorted.total, 205);
  assert.equal(sorted.rows[0]?.["id"], last.id);
}

test("query and collection search, filter, and sort rows beyond the first source page", async () => {
  const env = await bootEnv();
  try {
    for (let i = 0; i < 205; i++) await createNode(env, "repository", { name: `repo-${String(i).padStart(3, "0")}` });

    const sourceOperation = "repository.list";
    const sourceKind = "code.repository";
    const queryId = await createNode(env, "data-query", { slug: "repos", title: "Repos", sourceOperation, sourceKind });
    const collectionId = await createNode(env, "data-collection", {
      slug: "repos",
      name: "Repos",
      sourceOperation,
      sourceKind,
    });
    const { items } = await env.call<{ items: readonly { id: string; name: string }[] }>(sourceOperation, {
      offset: 200,
      limit: 5,
    });
    const last = items.at(-1);
    assert.ok(last);
    await env.call("repository.update", { id: last.id, requestId: env.req(), patch: { default_branch: "zz-last" } });

    for (const [op, id] of [
      ["data-query.rows", queryId],
      ["data-collection.rows", collectionId],
    ] as const) {
      await verifyLaterRow(env, op, id, last);
    }
  } finally {
    await env.stop();
  }
});

async function seedRepositoryQueries(env: Awaited<ReturnType<typeof bootEnv>>) {
  const source = { sourceOperation: "repository.list", sourceKind: "code.repository" };
  const id = await createNode(env, "data-query", {
    ...source,
    slug: "ws:repository",
    title: "Repositories",
    defaultColumns: ["name"],
  });
  const customId = await createNode(env, "data-query", {
    ...source,
    slug: "my-repos",
    title: "My repositories",
    defaultColumns: ["url"],
  });
  const defaults = await env.call<{ queries: readonly { id: string; owner: string; created: boolean }[] }>(
    "data-query.ensure-defaults",
    { space: "ws" },
  );
  assert.deepEqual(
    defaults.queries.find((q) => q.owner === "repository"),
    { id, owner: "repository", created: false },
  );
  return { id, customId };
}

test("existing system queries use current entity columns with saved view overrides", async () => {
  const env = await bootEnv();
  try {
    const { id, customId } = await seedRepositoryQueries(env);
    const readColumns = async (queryId: string, settings?: ViewSpec) =>
      (await env.call<RowsResult>("data-query.rows", settings ? { id: queryId, settings } : { id: queryId })).view
        ?.columns;
    assert.deepEqual(await readColumns(id), ["title", "summary", "default_branch", "tree_snapshot", "updatedAt"]);
    assert.deepEqual(await readColumns(customId), ["url"]);

    const source = { entityKind: "view.query", id };
    await env.call("saved-view.save", { source, title: "URLs first", settings: { columns: ["url", "name"] } });
    const { views } = await env.call<{ views: readonly { title: string; settings: ViewSpec }[] }>(
      "saved-view.list-for-source",
      { source },
    );
    const saved = views.find((view) => view.title === "URLs first");
    assert.ok(saved);
    assert.deepEqual(await readColumns(id, saved.settings), ["url", "name"]);

    const descriptors = await env.kernel.use(operations, (api) => api.describeAll?.() ?? []);
    assert.deepEqual(
      descriptors.find((op) => op.name === entityTestOperations("milestone").list.name)?.collection?.columns,
      ["shortId", "title", "summary", "updatedAt"],
    );
    assert.deepEqual(
      descriptors.find((op) => op.name === entityTestOperations("data-query").list.name)?.collection?.columns,
      ["title", "summary", "updatedAt"],
    );
  } finally {
    await env.stop();
  }
});

async function queryPageContext(env: Awaited<ReturnType<typeof bootEnv>>): Promise<UiComponentContext> {
  return {
    instanceId: "query",
    componentId: "page.object",
    signal: new AbortController().signal,
    operations: await env.kernel.use(operations, (api) => api.describeAll?.() ?? []),
    invoke: env.call,
    renderBlock: () => {
      throw new Error("Unexpected block render");
    },
    renderComponent: () => Promise.reject(new Error("Unexpected component render")),
    component: () => {
      throw new Error("Unexpected component lookup");
    },
  };
}

test("system query titles follow the interface language", async () => {
  const env = await bootEnv();
  const previous = localization();
  try {
    const { id, customId } = await seedRepositoryQueries(env);
    const context = await queryPageContext(env);
    let language = "en";
    installLocalization({
      language: () => language,
      languages: () => ["en", "ru"],
      select: (value) => {
        language = value;
      },
      subscribe: () => () => {},
      translate: (_namespace, dictionaries, key) => dictionaries[language]?.[key] ?? dictionaries.en?.[key] ?? key,
    });
    const load = (queryId: string) =>
      loadObjectModel(
        { ...context, operations: translateOperations(context.operations) },
        { entityKind: "view.query", id: queryId },
        context.signal,
      );
    assert.equal((await load(id)).model.title, "Repositories");
    language = "ru";
    const localized = await load(id);
    assert.equal(localized.model.title, "Репозитории");
    assert.equal(localized.rawEntity["title"], "Repositories");
    assert.equal((await load(customId)).model.title, "My repositories");
  } finally {
    installLocalization(previous);
    await env.stop();
  }
});
