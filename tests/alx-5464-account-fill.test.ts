import { isJsonValue } from "../packages/contracts/object/src/index.ts";
import { jsonObject } from "../packages/contracts/ui/src/index.ts";
import { z } from "zod";
import { entityPageReply, entityWriteReply } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FillEntityIntent, FillRelationIntent } from "../packages/contracts/fill/src/index.ts";
import { graph, graphRow, graphStorage, GRAPH_EVENTS, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation, operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { createEntityPerson, entityPerson, personKind } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { REPO_RELATIONS } from "../apps/madarch/src/fill-kinds.ts";
import { buildRepoBatch } from "../plugins/fill/repo/src/builder.ts";
import type { RepoKinds } from "../plugins/fill/repo/src/code.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { schema as accountSchema } from "../plugins/entity/account/src/schema.ts";
import { schema as personSchema } from "../plugins/entity/person/src/schema.ts";
import { schema as commitSchema } from "../plugins/entity/commit/src/schema.ts";
import { allowedRelationsFor, parseEditSchema } from "../plugins/page/object/src/schema-edit.ts";
import { schemaView } from "../packages/entity-runtime/src/schema.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";

const outgoingReply = graphRow.and(
  z.object({
    outgoing: z.array(z.object({ relationType: z.string(), toId: z.string() })),
  }),
);
const outcomeReply = graphRow.and(z.object({ outcome: z.string() }));
const personReply = entityWriteReply.and(outcomeReply);

const accountList = defineOperation<GraphRow, z.infer<typeof entityPageReply>>("account.list", (raw) =>
  entityPageReply.parse(raw),
);
const fileList = defineOperation<GraphRow, z.infer<typeof entityPageReply>>("file.list", (raw) =>
  entityPageReply.parse(raw),
);
const commitList = defineOperation<GraphRow, z.infer<typeof entityPageReply>>("commit.list", (raw) =>
  entityPageReply.parse(raw),
);
const commitGet = defineOperation<GraphRow, z.infer<typeof outgoingReply>>("commit.get", (raw) =>
  outgoingReply.parse(raw),
);
const accountGet = defineOperation<GraphRow, z.infer<typeof outgoingReply>>("account.get", (raw) =>
  outgoingReply.parse(raw),
);
const personCreate = defineOperation<GraphRow, z.infer<typeof personReply>>("person.create", (raw) =>
  personReply.parse(raw),
);
const accountLink = defineOperation<GraphRow, z.infer<typeof outcomeReply>>("account.relation.link", (raw) =>
  outcomeReply.parse(raw),
);
const personLink = defineOperation<GraphRow, z.infer<typeof outcomeReply>>("person.relation.link", (raw) =>
  outcomeReply.parse(raw),
);
const accountLinkBatch = defineOperation<GraphRow, z.infer<typeof outcomeReply>>("account.relation.link-batch", (raw) =>
  outcomeReply.parse(raw),
);
const personLinkBatch = defineOperation<GraphRow, z.infer<typeof outcomeReply>>("person.relation.link-batch", (raw) =>
  outcomeReply.parse(raw),
);

const KINDS: RepoKinds = {
  repository: "code.repository",
  directory: "code.directory",
  file: "code.file",
  module: "code.module",
  symbol: "code.symbol",
  account: accountSchema.kind,
  commit: commitSchema.kind,
};

describe("ALX-5464 account & commit schema contracts", () => {
  test("account schema defines uid technical key, kind enum, and belongsTo/maintainedBy relations", () => {
    expect(accountSchema.fields.uid.technical).toBe(true);
    expect(accountSchema.key).toEqual(["uid"]);
    expect(accountSchema.fields.kind.values).toEqual(["user", "bot", "service"]);
    expect(accountSchema.relations.out).toContain("belongsTo");
    expect(accountSchema.relations.out).toContain("maintainedBy");
    expect(accountSchema.relations.in).toContain("authoredBy");

    expect(personSchema.fields.uid.technical).toBe(true);
    expect(personSchema.key).toEqual(["uid"]);
    expect(personSchema.relations.in).toContain("belongsTo");
    expect(personSchema.relations.in).toContain("maintainedBy");

    expect(commitSchema.relations.out).toContain("authoredBy");
    expect(commitSchema.relations.out).toContain("commit");
  });

  test("account locales cover all fields, enum values, and relation directions in ru and en", () => {
    const { en, ru } = accountSchema.locales;
    for (const field of Object.keys(accountSchema.fields)) {
      expect(en[`field-${field}` as keyof typeof en]).toBeTruthy();
      expect(ru[`field-${field}` as keyof typeof ru]).toBeTruthy();
    }
    for (const val of accountSchema.fields.kind.values) {
      expect(en[`value-${val}` as keyof typeof en]).toBeTruthy();
      expect(ru[`value-${val}` as keyof typeof ru]).toBeTruthy();
    }
    for (const rel of [...accountSchema.relations.out, ...accountSchema.relations.in]) {
      expect(en[`rel-${rel}:forward` as keyof typeof en]).toBeTruthy();
      expect(ru[`rel-${rel}:forward` as keyof typeof ru]).toBeTruthy();
      expect(en[`rel-${rel}:inverse` as keyof typeof en]).toBeTruthy();
      expect(ru[`rel-${rel}:inverse` as keyof typeof ru]).toBeTruthy();
    }
  });
});

describe("ALX-5464 fill/repo accounts & commits", () => {
  test("creates distinct accounts for name variants and bots, and commit nodes with authoredBy/commit edges", () => {
    const batch = buildRepoBatch(
      {
        name: "madarch",
        commitSha: "aaa111",
        defaultBranch: "main",
        url: null,
        files: [{ path: "src/app.ts", content: "export const ok = true;\n", digest: "d1", bytes: 24, binary: false }],
        commits: [
          {
            sha: "aaa111",
            name: "shady2k",
            email: "shady2k@users.noreply.github.com",
            files: ["src/app.ts"],
            subject: "init",
            authorDate: "2026-12-24T10:00:00Z",
          },
          {
            sha: "bbb222",
            name: "Korachentsov Alexander",
            email: "shady2k@users.noreply.github.com",
            files: ["src/app.ts"],
            subject: "update",
            authorDate: "2026-12-24T11:00:00Z",
          },
          {
            sha: "ccc333",
            name: "shady2k-dev-bot[bot]",
            email: "12345+shady2k-dev-bot[bot]@users.noreply.github.com",
            files: ["src/app.ts"],
            subject: "bot fix",
            authorDate: "2026-12-24T12:00:00Z",
          },
        ],
      },
      KINDS,
      REPO_RELATIONS,
      "2026-12-24T12:00:00Z",
      "2026-12-24T12:00:00Z",
      new AbortController().signal,
    );

    const accounts = batch.intents.filter(
      (i): i is FillEntityIntent => i.intent === "entity" && i.entityKind === KINDS.account,
    );
    const persons = batch.intents.filter((i) => i.intent === "entity" && i.entityKind === personSchema.kind);
    const commits = batch.intents.filter(
      (i): i is FillEntityIntent => i.intent === "entity" && i.entityKind === KINDS.commit,
    );
    const authoredBy = batch.intents.filter((i) => i.intent === "relation" && i.relationType === "authoredBy");
    const commitEdges = batch.intents.filter(
      (i): i is FillRelationIntent => i.intent === "relation" && i.relationType === "commit",
    );

    expect(persons).toHaveLength(0);
    expect(accounts).toHaveLength(3);
    expect(commits).toHaveLength(3);
    expect(authoredBy).toHaveLength(3);
    expect(commits.every((c) => c.ownerRef === "code.repository:madarch")).toBe(true);
    expect(commitEdges).toHaveLength(3);
    expect(commitEdges.every((e) => e.toKind === KINDS.file)).toBe(true);

    const byName = new Map(accounts.map((a) => [String(a.fields.name), a.fields]));
    expect(byName.get("shady2k")?.kind).toBe("user");
    expect(byName.get("Korachentsov Alexander")?.kind).toBe("user");
    expect(byName.get("shady2k-dev-bot[bot]")?.kind).toBe("bot");
    expect(byName.get("shady2k")?.uid).not.toBe(byName.get("Korachentsov Alexander")?.uid);
  });

  test("preserves commit links to deleted files and records removed_at only from Git deletedFiles", () => {
    const batch = buildRepoBatch(
      {
        name: "madarch",
        commitSha: "bbb222",
        defaultBranch: "main",
        url: null,
        files: [{ path: "src/app.ts", content: "export const ok = true;\n", digest: "d1", bytes: 24, binary: false }],
        commits: [
          {
            sha: "bbb222",
            name: "shady2k",
            email: "shady2k@users.noreply.github.com",
            files: ["src/old.ts", "src/outside.ts"],
            deletedFiles: ["src/old.ts"],
            subject: "remove old.ts",
            authorDate: "2026-12-24T12:00:00Z",
          },
          {
            sha: "aaa111",
            name: "shady2k",
            email: "shady2k@users.noreply.github.com",
            files: ["src/old.ts", "src/app.ts"],
            subject: "add files",
            authorDate: "2026-12-24T10:00:00Z",
          },
        ],
      },
      KINDS,
      REPO_RELATIONS,
      "2026-12-24T12:00:00Z",
      "2026-12-24T12:00:00Z",
      new AbortController().signal,
    );

    const oldFileRef = `${KINDS.file}:madarch:src/old.ts`;
    const deletedFiles = batch.intents.filter(
      (i): i is FillEntityIntent => i.intent === "entity" && i.ref === oldFileRef,
    );
    expect(deletedFiles).toHaveLength(1);
    expect(deletedFiles[0]?.fields.path).toBe("src/old.ts");
    expect(deletedFiles[0]?.fields.removed_at).toBe("2026-12-24T12:00:00Z");

    const outsideFileRef = `${KINDS.file}:madarch:src/outside.ts`;
    const outsideFiles = batch.intents.filter(
      (i): i is FillEntityIntent => i.intent === "entity" && i.ref === outsideFileRef,
    );
    expect(outsideFiles).toHaveLength(1);
    expect(outsideFiles[0]?.fields.removed_at).toBeUndefined();

    const containsOld = batch.intents.filter(
      (i): i is FillRelationIntent =>
        i.intent === "relation" && i.relationType === "contains" && i.toRef === oldFileRef,
    );
    expect(containsOld).toHaveLength(0);

    const commitOld = batch.intents.filter(
      (i): i is FillRelationIntent => i.intent === "relation" && i.relationType === "commit" && i.toRef === oldFileRef,
    );
    expect(commitOld).toHaveLength(2);
  });

  test("filters outgoing relation types in schema-edit by endpointValues for account kind", () => {
    const rawSchema = schemaView(accountSchema);
    const parsed = parseEditSchema(jsonObject(isJsonValue(rawSchema) ? rawSchema : undefined) ?? {});
    expect(allowedRelationsFor(parsed.relationsOut, parsed.relationsEndpointValues, { kind: "user" })).toEqual([
      "belongsTo",
    ]);
    expect(allowedRelationsFor(parsed.relationsOut, parsed.relationsEndpointValues, { kind: "bot" })).toEqual([
      "maintainedBy",
    ]);
    expect(allowedRelationsFor(parsed.relationsOut, parsed.relationsEndpointValues, { kind: "service" })).toEqual([
      "maintainedBy",
    ]);
  });
});

describe("ALX-5464 write validation and rerun persistence", () => {
  const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
    graphId: c.workspaceId,
    subject: c.principal.id,
    revision: c.revision,
  });

  function makeRepoWithDeletedFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-alx5464-"));
    const put = (r: string, c: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true });
      fs.writeFileSync(path.join(dir, r), c, "utf8");
    };
    const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
    git("init");
    git("config", "user.name", "Alice");
    git("config", "user.email", "alice@example.com");
    put("src/keep.ts", "export const keep = 1;\n");
    put("src/gone.ts", "export const gone = 1;\n");
    put("apps/outside.ts", "export const outside = 1;\n");
    git("add", ".");
    git("commit", "-m", "initial");

    git("config", "user.name", "ci-bot[bot]");
    git("config", "user.email", "ci-bot[bot]@users.noreply.github.com");
    fs.rmSync(path.join(dir, "src/gone.ts"));
    git("add", "-A");
    git("commit", "-m", "delete gone.ts");

    return {
      dir,
      cleanup: () => {
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  test("enforces account kind and endpoints on write and preserves manual links across fill reruns", async () => {
    const fx = makeRepoWithDeletedFile();
    const ent = [
      ["repository", repositoryKind, entityRepository, createEntityRepository],
      ["directory", directoryKind, entityDirectory, createEntityDirectory],
      ["file", fileKind, entityFile, createEntityFile],
      ["module", moduleKind, entityModule, createEntityModule],
      ["symbol", symbolKind, entitySymbol, createEntitySymbol],
      ["account", accountKind, entityAccount, createEntityAccount],
      ["commit", commitKind, entityCommit, createEntityCommit],
      ["person", personKind, entityPerson, createEntityPerson],
    ] as const;
    const perms = ["graph.read", "fill.read", "fill.write", ...ent.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
    const host = {
      current: () => ({
        principal: { id: "alice" },
        workspaceId: "g-5464",
        revision: "1",
        permissions: perms,
        opaque: undefined,
        signal: new AbortController().signal,
      }),
      subscribe: () => () => {},
    };
    const grants = {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(
        ent.map(([p, kind, t]) => [
          `system.entity.${p}`,
          { read: [graph], provide: [{ ...t, extensions: [{ slot: "entity", id: kind }] }] },
        ]),
      ),
      "fill.repo": { read: [], provide: [fillRepo] },
      "platform.fill": {
        read: [operations, operationRegistry, fillRepo],
        provide: [{ name: "fill", version: "1.0.0" }],
      },
      operations: { read: ent.map(([, , t]) => t), provide: [operations, operationRegistry] },
    };
    const k = createKernel({
      plugins: [
        createMemoryGraphStorage(),
        createGraph(),
        ...ent.map(([, , , cr]) => cr({ resolveScope: scopeOf, now: () => "2026-12-24T12:00:00.000Z" })),
        createOperations({
          validator: createContractValidator(),
          host,
          providers: ent.map(([p, , token]) => ({ token, owner: p, prefix: p })),
          allowRegistration: true,
        }),
        createFillRepo({
          kinds: {
            repository: repositoryKind,
            directory: directoryKind,
            file: fileKind,
            module: moduleKind,
            symbol: symbolKind,
            account: accountKind,
            commit: commitKind,
          },
          relations: REPO_RELATIONS,
        }),
        createFill({
          resolveSource: resolveFixtureSource,
          producerTokens: [fillRepo],
          now: () => "2026-12-24T12:00:00.000Z",
        }),
      ],
      grants,
      inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    });

    await k.start();
    try {
      const src = { kind: "git-repo", path: fx.dir, include: ["src"] };
      const r1 = await k.use(operations, (o) => fillRun.call(o, { source: src, requestId: "fill-1" }));
      expect(r1.outcome).toBe("committed");

      const accounts = await k.use(operations, (o) => accountList.call(o, { limit: 50 }));
      const userAcc = accounts.items.find((a) => a.kind === "user");
      const botAcc = accounts.items.find((a) => a.kind === "bot");
      expect(userAcc).toBeDefined();
      expect(botAcc).toBeDefined();

      const files = await k.use(operations, (o) => fileList.call(o, { limit: 50 }));
      const goneFile = files.items.find((f) => f.path === "src/gone.ts");
      expect(goneFile).toBeDefined();
      expect(goneFile?.removed_at).toBeTruthy();
      expect(files.items.find((f) => f.path === "apps/outside.ts")).toBeUndefined();

      const commits = await k.use(operations, (o) => commitList.call(o, { limit: 50 }));
      const deleteCommit = commits.items.find((c) => c.commitSubject === "delete gone.ts");
      expect(deleteCommit).toBeDefined();
      const deleteCommitDetail = await k.use(operations, (o) => commitGet.call(o, { id: deleteCommit!.id }));
      expect(deleteCommitDetail.outgoing.some((e) => e.relationType === "commit" && e.toId === goneFile!.id)).toBe(
        true,
      );

      const personRes = await k.use(operations, (o) =>
        personCreate.call(o, { uid: "alice-person", name: "Alice", requestId: "p-1" }),
      );
      expect(personRes.outcome).toBe("committed");
      const personId = personRes.value.entity.id;

      // Reject wrong kind or target on account.relation.link
      await expect(
        k.use(operations, (o) =>
          accountLink.call(o, {
            relationType: "belongsTo",
            fromId: botAcc!.id,
            toId: personId,
            requestId: "bad-1",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      await expect(
        k.use(operations, (o) =>
          accountLink.call(o, {
            relationType: "maintainedBy",
            fromId: userAcc!.id,
            toId: personId,
            requestId: "bad-2",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      await expect(
        k.use(operations, (o) =>
          accountLink.call(o, {
            relationType: "belongsTo",
            fromId: userAcc!.id,
            toId: goneFile!.id,
            requestId: "bad-3",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      await expect(
        k.use(operations, (o) =>
          personLink.call(o, {
            relationType: "belongsTo",
            fromId: goneFile!.id,
            toId: personId,
            requestId: "bad-4",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      // Reject wrong account kind from person side (single + batch) and account batch
      await expect(
        k.use(operations, (o) =>
          personLink.call(o, {
            relationType: "belongsTo",
            fromId: botAcc!.id,
            toId: personId,
            requestId: "bad-5",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      await expect(
        k.use(operations, (o) =>
          personLink.call(o, {
            relationType: "maintainedBy",
            fromId: userAcc!.id,
            toId: personId,
            requestId: "bad-6",
          }),
        ),
      ).rejects.toThrow(/Operation failed/);

      const badBatch1 = await k.use(operations, (o) =>
        accountLinkBatch.call(o, {
          items: [{ relationType: "belongsTo", fromId: botAcc!.id, toId: personId }],
          progress: { runId: "r-1", producerId: "test", processed: 1, total: 1 },
          requestId: "bad-batch-1",
        }),
      );
      expect(badBatch1.outcome).not.toBe("committed");

      const badBatch2 = await k.use(operations, (o) =>
        personLinkBatch.call(o, {
          items: [{ relationType: "maintainedBy", fromId: userAcc!.id, toId: personId }],
          progress: { runId: "r-2", producerId: "test", processed: 1, total: 1 },
          requestId: "bad-batch-2",
        }),
      );
      expect(badBatch2.outcome).not.toBe("committed");

      const userBefore = await k.use(operations, (o) => accountGet.call(o, { id: userAcc!.id }));
      const botBefore = await k.use(operations, (o) => accountGet.call(o, { id: botAcc!.id }));
      expect(userBefore.outgoing).toHaveLength(0);
      expect(botBefore.outgoing).toHaveLength(0);

      // Valid links succeed
      const okUser = await k.use(operations, (o) =>
        accountLink.call(o, {
          relationType: "belongsTo",
          fromId: userAcc!.id,
          toId: personId,
          requestId: "ok-1",
        }),
      );
      expect(okUser.outcome).toBe("committed");

      const okBot = await k.use(operations, (o) =>
        accountLink.call(o, {
          relationType: "maintainedBy",
          fromId: botAcc!.id,
          toId: personId,
          requestId: "ok-2",
        }),
      );
      expect(okBot.outcome).toBe("committed");

      // Rerun preserves manual links and deleted file commit relation
      const r2 = await k.use(operations, (o) => fillRun.call(o, { source: src, requestId: "fill-2" }));
      expect(r2.outcome).toBe("committed");

      const userAfter = await k.use(operations, (o) => accountGet.call(o, { id: userAcc!.id }));
      expect(userAfter.outgoing.some((e) => e.relationType === "belongsTo" && e.toId === personId)).toBe(true);

      const botAfter = await k.use(operations, (o) => accountGet.call(o, { id: botAcc!.id }));
      expect(botAfter.outgoing.some((e) => e.relationType === "maintainedBy" && e.toId === personId)).toBe(true);
    } finally {
      await k.stop();
      fx.cleanup();
    }
  });
});
