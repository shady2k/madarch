import { expect, test } from "bun:test";
import { ADR_MATCH_RULES } from "../plugins/entity/adr/src/index.ts";
import { describesRelation, documentsRelation } from "../plugins/entity/document/src/index.ts";
import { buildMarkdownBatch } from "../plugins/fill/markdown/src/builder.ts";
import { parseMarkdown } from "../plugins/fill/markdown/src/parse.ts";

const MARKDOWN_RELATIONS = { documents: documentsRelation, describes: describesRelation };

const ADR_BODY = [
  "# Авторизация CLI и MCP",
  "",
  "**Статус:** принято (22.12.2026)",
  "",
  "## Контекст",
  "C.",
  "",
  "## Решение",
  "D.",
  "",
  "## Последствия",
  "P.",
  "",
].join("\n");

test("markdown ADR splits identifier from title and reads Статус line", () => {
  const parsed = parseMarkdown("docs/wiki/alx-5286/adr-0008.md", ADR_BODY, ADR_MATCH_RULES);
  expect(parsed.isAdr).toBe(true);
  expect(parsed.identifier).toBe("ADR-0008");
  expect(parsed.title).toBe("Авторизация CLI и MCP");
  expect(parsed.status).toBe("accepted");
});

test("markdown ADR keeps frontmatter identifier and status over derived values", () => {
  const content = "---\nidentifier: ADR-0042\nstatus: rejected\n---\n# Real title\n\n## Context\nC.\n";
  const parsed = parseMarkdown("docs/adr/adr-0001.md", content, ADR_MATCH_RULES);
  expect(parsed.identifier).toBe("ADR-0042");
  expect(parsed.status).toBe("rejected");
  expect(parsed.title).toBe("Real title");
});

test("markdown batch emits separate number, heading, and localized status", () => {
  const file = {
    path: "docs/adr/adr-0007.md",
    content: "# Граница модулей\n\n**Статус:** предложено\n\n## Контекст\nC\n\n## Решение\nD\n",
    digest: "abc",
    lines: 9,
  };
  const batch = buildMarkdownBatch(
    { sourceName: "repo", commitSha: "abc", files: [file] },
    { adr: "doc.adr" },
    MARKDOWN_RELATIONS,
    "2026-12-24T00:00:00Z",
    "2026-12-24T00:00:00Z",
    undefined,
    { adrRules: ADR_MATCH_RULES },
  );
  const intent = batch.intents.find((item) => item.intent === "entity" && item.entityKind === "doc.adr");
  expect(intent?.intent).toBe("entity");
  const fields = intent?.intent === "entity" ? (intent.fields as Record<string, unknown>) : {};
  expect([fields.identifier, fields.title, fields.status, fields.context, fields.decision]).toEqual([
    "ADR-0007",
    "Граница модулей",
    "proposed",
    "C",
    "D",
  ]);
});

test("markdown batch keeps glossary file as document and emits no glossary terms", () => {
  const glossary = {
    path: "docs/glossary.md",
    content: "# Glossary\n\n- **Graph**: Nodes and edges.\n",
    digest: "g1",
    lines: 3,
  };
  const batch = buildMarkdownBatch(
    { sourceName: "repo", commitSha: "abc", files: [glossary] },
    { document: "doc.document", adr: "doc.adr" },
    MARKDOWN_RELATIONS,
    "2026-12-24T00:00:00Z",
    "2026-12-24T00:00:00Z",
    undefined,
    { adrRules: ADR_MATCH_RULES },
  );
  expect(batch.intents.filter((i) => i.intent === "entity").map((i) => i.entityKind)).toEqual(["doc.document"]);
});

test("markdown status ignores fenced examples and non-ADR files", () => {
  const fenced = ["# Заголовок", "", "```md", "**Статус:** отклонено", "```", "", "**Статус:** принято", ""].join("\n");
  expect(parseMarkdown("docs/adr/adr-0010.md", fenced, ADR_MATCH_RULES).status).toBe("accepted");
  const exampleOnly = ["# Заголовок", "", "```", "**Статус:** отклонено", "```"].join("\n");
  expect(parseMarkdown("docs/adr/adr-0011.md", exampleOnly, ADR_MATCH_RULES).status).toBeUndefined();
  expect(parseMarkdown("docs/guide/status.md", "**Статус:** принято", ADR_MATCH_RULES).status).toBeUndefined();
});
