import { describe, expect, test } from "bun:test";
import type { FillEntityIntent } from "../packages/contracts/fill/src/index.ts";
import { buildRepoBatch } from "../plugins/fill/repo/src/builder.ts";
import type { RepoKinds } from "../plugins/fill/repo/src/code.ts";
import { schema as accountSchema } from "../plugins/entity/account/src/schema.ts";
import { schema as personSchema } from "../plugins/entity/person/src/schema.ts";
import { schema as commitSchema } from "../plugins/entity/commit/src/schema.ts";
import { moduleFolderRelation } from "../plugins/entity/module/src/index.ts";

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
      { moduleFolder: moduleFolderRelation },
      "2026-12-24T12:00:00Z",
      "2026-12-24T12:00:00Z",
      new AbortController().signal,
    );

    const accounts = batch.intents.filter(
      (i): i is FillEntityIntent => i.intent === "entity" && i.entityKind === KINDS.account,
    );
    const persons = batch.intents.filter((i) => i.intent === "entity" && i.entityKind === personSchema.kind);
    const commits = batch.intents.filter((i) => i.intent === "entity" && i.entityKind === KINDS.commit);
    const authoredBy = batch.intents.filter((i) => i.intent === "relation" && i.relationType === "authoredBy");
    const commitEdges = batch.intents.filter((i) => i.intent === "relation" && i.relationType === "commit");

    expect(persons).toHaveLength(0);
    expect(accounts).toHaveLength(3);
    expect(commits).toHaveLength(3);
    expect(authoredBy).toHaveLength(3);
    expect(commitEdges.length).toBeGreaterThanOrEqual(6);

    const byName = new Map(accounts.map((a) => [String(a.fields.name), a.fields]));
    expect(byName.get("shady2k")?.kind).toBe("user");
    expect(byName.get("Korachentsov Alexander")?.kind).toBe("user");
    expect(byName.get("shady2k-dev-bot[bot]")?.kind).toBe("bot");
    expect(byName.get("shady2k")?.uid).not.toBe(byName.get("Korachentsov Alexander")?.uid);
  });
});
