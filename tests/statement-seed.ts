import assert from "node:assert/strict";
import { statementOperations } from "../test-support/statement-operations.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";

const commitSha = "ccc39c917ca997a74413c21e95de2d68c0805b8f";
const anchors = [
  [
    "packages/kernel/src/composition.ts",
    1,
    96,
    "1, 63, 90–96",
    "e50040387d9e0ce23d2d24b2242a8226aac3d63e2ef4760117cd5654c38c6326",
  ],
  ["gates/policy.ts", 41, 41, "41", "e4065e8c27d3d97792f25db6377fc696b8ea6e6ad2b1111eda3f636ae628f608"],
  ["gates/g1-g2.ts", 49, 50, "49–50", "9bca54f5c1ba8397ca548fab5ca8b41b26ca27314b74bbb91420ca25194d9d05"],
] as const;

const rows = [
  ["Регистрация плагинов через Cordis", "Ядро регистрирует плагины через Cordis", "available", "supported"],
  [
    "Причина выбора Cordis не зафиксирована",
    "Причина выбора Cordis пока не зафиксирована: ADR-0003 описывает принцип независимых плагинов, а не причину выбора Cordis.",
    "missing",
    "unknown",
  ],
  [
    "Граница импорта Cordis",
    "Импорт @deepseek-ai/cordis разрешён только в composition.ts ядра",
    "available",
    "supported",
  ],
] as const;

type Invoke = Operations["invoke"];
export async function seedWikiStatements(invoke: Invoke, fileIds: readonly [string, string, string]) {
  const ids = [];
  for (const [order, [name, text, availability, support]] of rows.entries()) {
    const input = {
      page: "home",
      section: "kernel",
      name,
      order,
      text,
      language: "ru",
      author: "fixture",
      authorKind: "person",
      availability,
      support,
      acceptance: "proposed",
      freshness: "fresh",
    };
    const { value } = await statementOperations.upsert.call({ invoke }, { ...input, requestId: `sample:${name}` });
    ids.push(value.entity.id);
  }
  for (const [index, [path, lineStart, lineEnd, note, digest]] of anchors.entries()) {
    const fromId = ids[index === 0 ? 0 : 2];
    const toId = fileIds[index];
    assert.ok(fromId && toId);
    await statementOperations.link.call(
      { invoke },
      {
        fromId,
        toId,
        relationType: "grounded-in",
        requestId: `sample:anchor:${path}`,
        note,
        evidence: { source: "git", path, lineStart, lineEnd, commitSha, digest },
      },
    );
  }
  return ids;
}
