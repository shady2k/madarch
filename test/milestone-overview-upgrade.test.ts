import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, validate, buildSchema } from "graphql";
import { readKindAssertions } from "../src/graph/records.js";
import { validateProductManifests, publishValidatedManifests } from "../src/graph/manifest-publication.js";
import { graphContractOf } from "../src/fill/stages/plugin-contract.js";
import { withManifestContract } from "../src/graph/manifest-contract.js";
import { withAssertionContract } from "../src/graph/system-contract.js";
import { publishGraphDrafts } from "../src/graph/write.js";
import { executeGraphql, type MessageBody } from "../src/graph/graphql-execute.js";
import { publishedManifestOf } from "../src/graphql/manifest.js";
import { graphqlSchemaOf } from "../src/graphql/schema.js";
import { composePage, splitResponse, type Bootstrap } from "../src/page-contract/index.js";
import { newUid } from "../src/graph/uid.js";
import { CATALOG_FILES } from "../src/knowledge/catalog-assets.js";
import { createTestDatabaseOwner } from "./test-database.js";
import { bindTestWriteCapability } from "./write-capability-fixture.js";
import { gitEnv } from "./git-env.js";
import { SAMPLE_IDENTITY } from "./knowledge-fixture.js";

test("legacy templates upgrade in memory, preserve customized native-task bindings, and prune incomplete comment schemas", async () => {
  // 2. Legacy existing-product adaptation in memory (both pre-milestone native-task.yaml and Dec-5 entity.yaml-only), without touching disk
  const fixtureRoot = mkdtempSync(join(tmpdir(), "madarch-legacy-milestone-"));
  try {
    const pDir = join(fixtureRoot, "legacy");
    mkdirSync(join(pDir, "madarch/kinds/work/planning"), { recursive: true });
    mkdirSync(join(pDir, "madarch/kinds/work/execution"), { recursive: true });
    mkdirSync(join(pDir, "templates"), { recursive: true });
    writeFileSync(join(pDir, "workspace.yaml"), "schemaVersion: 1\nid: 2e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d44\nname: Legacy milestone product\n");
    writeFileSync(join(pDir, "madarch/catalog.yaml"), `language: en
purposes:
  work:
    labels: { en: Work, ru: Работы }
    order: 10
groups:
  work:
    en: Work
    ru: Работы
    short: { en: Work, ru: Работы }
    open: true
  work.planning:
    en: Planning
    ru: Планирование
    short: { en: Planning, ru: Планирование }
    parent: work
  work.execution:
    en: Execution
    ru: Выполнение
    short: { en: Execution, ru: Выполнение }
    parent: work
catalog:
  subgroup-kind-bound: 12
  attributes: [status]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    parent: null
    hasPart: { labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } } }
properties:
  status: { en: Status, ru: Статус }
edges:
- name: parent
  from: [stage, task]
  to: [milestone, stage]
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: parent, in: children }, ru: { out: родитель, in: дочерние } }
- name: hasPart
  from: [milestone, stage]
  to: [stage, task]
  cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  labels: { en: { out: has part, in: part of }, ru: { out: содержит, in: часть } }
`);
    writeFileSync(join(pDir, "madarch/kinds/work/planning/milestone.yaml"), `id: local.milestone
purpose: work
definition: Milestone
sources: [https://example.test/m]
acquisition: [conversation]
relation-constraints: { out: [hasPart], in: [parent] }
template-policy: page
source: graph
title: name
labels: { en: { one: Milestone, many: Milestones }, ru: { one: Веха, many: Вехи } }
description: { en: Milestone, ru: Веха }
fields:
  - { name: name, type: text, producers: [person] }
  - { name: criterion, type: text, nullable: true, producers: [person] }
key: [name]
`);
    writeFileSync(join(pDir, "madarch/kinds/work/planning/stage.yaml"), `id: local.stage
purpose: work
definition: Stage with custom satisfies
sources: [https://example.test/s]
acquisition: [conversation]
relation-constraints: { out: [parent, hasPart], in: [parent, hasPart] }
template-policy: page
source: graph
title: name
labels: { en: { one: Stage, many: Stages }, ru: { one: Этап, many: Этапы } }
description: { en: Stage, ru: Этап }
details:
  - field: status
    statuses: [draft, accepted]
    satisfies: [accepted]
    transitions: [{ from: draft, to: accepted }]
fields:
  - { name: name, type: text, producers: [person] }
  - { name: acceptance_criterion, type: text, nullable: true, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [name]
`);
    writeFileSync(join(pDir, "madarch/kinds/work/execution/task.yaml"), `id: local.task
purpose: work
definition: Task
sources: [https://example.test/t]
acquisition: [conversation]
relation-constraints: { out: [parent], in: [hasPart] }
template-policy: page
source: graph
title: title
labels: { en: { one: Task, many: Tasks }, ru: { one: Задача, many: Задачи } }
description: { en: Task, ru: Задача }
details:
  - field: status
    statuses: [open, finished]
    satisfies: [finished]
    transitions: [{ from: open, to: finished }]
fields:
  - { name: title, type: text, producers: [person] }
  - { name: done_criterion, type: text, nullable: true, producers: [person] }
  - { name: status, type: text, nullable: true, producers: [person] }
key: [title]
`);
    const legacyNativeTask = CATALOG_FILES["templates/pages/native-task.yaml"]!.replace(
      "records: [native-task, task, epic, feature, stage]",
      "records: [native-task, task, epic, feature, milestone, stage]",
    );
    const entityYaml = CATALOG_FILES["templates/pages/entity.yaml"]!;
    writeFileSync(join(pDir, "templates/entity.yaml"), entityYaml);
    writeFileSync(join(pDir, "templates/native-task.yaml"), legacyNativeTask);
    const git = gitEnv(SAMPLE_IDENTITY);
    execFileSync("git", ["init", "-q"], { cwd: pDir, env: git });
    execFileSync("git", ["add", "-A"], { cwd: pDir, env: git });
    execFileSync("git", ["commit", "-qm", "legacy templates without milestone.yaml"], { cwd: pDir, env: git });

    const validated = validateProductManifests(pDir);
    if (!validated.ok) {
      throw new Error(validated.findings.map((one) => `${one.file}:${one.line}: ${one.message}`).join("\\n"));
    }
    if (validated.value === undefined) throw new Error("validated manifest missing");
    const legacyManifest = validated.value.manifest;
    const legacyPublished = publishedManifestOf(legacyManifest);
    const legacySchema = buildSchema(graphqlSchemaOf(legacyPublished));
    expect(legacyPublished.kinds.find((k) => k.name === "stage")?.statusWorkflow?.satisfies).toEqual(["accepted"]);
    expect(legacyPublished.kinds.find((k) => k.name === "task")?.statusWorkflow?.satisfies).toEqual(["finished"]);

    const { adaptStockHierarchyTemplates } = await import("../src/graph/stock-milestone-upgrade.js");
    const { readTemplate } = await import("../src/page-contract/template.js");
    const { templateBootstrap } = await import("../src/graph/product-templates.js");

    // Case A: post-Dec 11 product (entity + legacy native-task claiming milestone, no milestone.yaml)
    const filesA = [
      readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!,
      readTemplate(legacyNativeTask, { name: "native-task", file: "templates/native-task.yaml" }).template!,
    ];
    const bodiesA = new Map([["entity", entityYaml], ["native-task", legacyNativeTask]]);
    const findingsA: any[] = [];
    adaptStockHierarchyTemplates(filesA, bodiesA, findingsA, legacyManifest);
    expect(findingsA).toEqual([]);
    const bootA = templateBootstrap((await import("../src/graph/product-templates.js")).templatesOf(filesA, bodiesA, findingsA));
    expect(bootA.recordTemplates.find((r) => r.kind === "milestone")?.template).toBe("milestone");
    expect(bodiesA.get("milestone")).not.toContain("appliesTo");
    const composedA = composePage(bootA, { kind: "milestone", id: newUid() });
    expect(composedA.findings).toEqual([]);
    expect(validate(legacySchema, parse(composedA.operation))).toEqual([]);

    // Case B: Dec-5 product (entity.yaml only, no native-task.yaml, no milestone.yaml)
    const filesB = [readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!];
    const bodiesB = new Map([["entity", entityYaml]]);
    const findingsB: any[] = [];
    adaptStockHierarchyTemplates(filesB, bodiesB, findingsB, legacyManifest);
    expect(findingsB).toEqual([]);
    expect(filesB.some((f) => f.name === "milestone")).toBe(true);

    // Case C: User-authored custom milestone template is NEVER overwritten
    const customMilestone = "template: milestone\nrecords: [milestone]\nsections:\n  - id: custom\n    component: text\n    query: id\n    params: { path: id }\n";
    const filesC = [
      readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!,
      readTemplate(customMilestone, { name: "milestone", file: "templates/milestone.yaml" }).template!,
    ];
    const bodiesC = new Map([["entity", entityYaml], ["milestone", customMilestone]]);
    const findingsC: any[] = [];
    adaptStockHierarchyTemplates(filesC, bodiesC, findingsC, legacyManifest);
    expect(bodiesC.get("milestone")).toBe(customMilestone);

    // Case D: Customized native-task.yaml with user section (no relatedHierarchy) keeps milestone binding on live page
    const baseCustomNativeTask = legacyNativeTask.replace(/  - id: comments[\s\S]*?(?=  - id: outgoing)/, "");
    const customNativeTask = `${baseCustomNativeTask}  - id: customMilestoneNote\n    component: text\n    after: details\n    title: { en: Custom milestone note, ru: Заметка вехи }\n    query: label\n    params: { path: label }\n`;
    const filesD = [
      readTemplate(entityYaml, { name: "entity", file: "templates/entity.yaml" }).template!,
      readTemplate(customNativeTask, { name: "native-task", file: "templates/native-task.yaml" }).template!,
    ];
    const bodiesD = new Map([["entity", entityYaml], ["native-task", customNativeTask]]);
    const findingsD: any[] = [];
    adaptStockHierarchyTemplates(filesD, bodiesD, findingsD, legacyManifest);
    expect(findingsD).toEqual([]);
    const bootD = templateBootstrap((await import("../src/graph/product-templates.js")).templatesOf(filesD, bodiesD, findingsD));
    expect(bootD.recordTemplates.find((r) => r.kind === "milestone")?.template).toBe("native-task");
    const composedD = composePage(bootD, { kind: "milestone", id: newUid() });
    expect(composedD.findings).toEqual([]);
    expect(composedD.template).toBe("native-task");
    expect(composedD.sections.some((s) => s.id === "customMilestoneNote")).toBe(true);
    const fullSchemaD = buildSchema(graphqlSchemaOf(publishedManifestOf(legacyManifest)));
    expect(validate(fullSchemaD, parse(composedD.operation))).toEqual([]);

    // Verify stripTemplateRecords kept native-task.yaml disk bytes completely untouched
    expect(readFileSync(join(pDir, "templates/native-task.yaml"), "utf8")).toBe(legacyNativeTask);

    // Case E: Old product with comment + appliesTo but WITHOUT comment-author prunes comments section cleanly and executes
    const pDirE = join(fixtureRoot, "legacy-incomplete-comment");
    mkdirSync(join(pDirE, "madarch/kinds/work/planning"), { recursive: true });
    mkdirSync(join(pDirE, "madarch/kinds/work/coordination"), { recursive: true });
    mkdirSync(join(pDirE, "templates"), { recursive: true });
    writeFileSync(join(pDirE, "workspace.yaml"), "schemaVersion: 1\nid: 3e5c4d90-9f3a-4c7e-b2d1-0a4f6e2b1d55\nname: Incomplete comment schema\n");
    writeFileSync(join(pDirE, "madarch/catalog.yaml"), `language: en
purposes:
  work:
    labels: { en: Work, ru: Работы }
    order: 10
groups:
  work: { en: Work, ru: Работы, short: { en: Work, ru: Работы }, open: true }
  work.planning: { en: Planning, ru: Планирование, short: { en: Planning, ru: Планирование }, parent: work }
  work.coordination: { en: Coordination, ru: Обсуждение, short: { en: Coordination, ru: Обсуждение }, parent: work }
catalog:
  subgroup-kind-bound: 12
  attributes: [status]
  origin-marks: [conversation]
  extractor-mark: extractor
  template-policies: [page, member, none]
  relations:
    parent: null
    appliesTo: null
properties:
  status: { en: Status, ru: Статус }
edges:
- name: parent
  from: [stage]
  to: [milestone, stage]
  behaviour: hierarchy
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: parent, in: children }, ru: { out: родитель, in: дочерние } }
- name: appliesTo
  from: [comment]
  to: [milestone, stage]
  cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  labels: { en: { out: applies to, in: comments }, ru: { out: относится к, in: комментарии } }
`);
    writeFileSync(join(pDirE, "madarch/kinds/work/planning/milestone.yaml"), readFileSync(join(pDir, "madarch/kinds/work/planning/milestone.yaml"), "utf8").replace("relation-constraints: { out: [hasPart], in: [parent] }", "relation-constraints: { out: [], in: [parent, appliesTo] }"));
    writeFileSync(join(pDirE, "madarch/kinds/work/planning/stage.yaml"), readFileSync(join(pDir, "madarch/kinds/work/planning/stage.yaml"), "utf8").replace("relation-constraints: { out: [parent, hasPart], in: [parent, hasPart] }", "relation-constraints: { out: [parent], in: [parent, appliesTo] }"));
    writeFileSync(join(pDirE, "madarch/kinds/work/coordination/comment.yaml"), `id: local.comment
purpose: work
definition: Comment without author edge
sources: [https://example.test/c]
acquisition: [conversation]
relation-constraints: { out: [appliesTo], in: [] }
template-policy: member
member: { relation: appliesTo, direction: out }
source: graph
title: body
labels: { en: { one: Comment, many: Comments }, ru: { one: Комментарий, many: Комментарии } }
description: { en: Comment, ru: Комментарий }
fields:
  - { name: body, type: text, producers: [person] }
  - { name: created_at, type: timestamp, nullable: true, producers: [person] }
key: []
`);
    writeFileSync(join(pDirE, "templates/entity.yaml"), entityYaml);
    writeFileSync(join(pDirE, "templates/native-task.yaml"), legacyNativeTask);
    execFileSync("git", ["init", "-q"], { cwd: pDirE, env: git });
    execFileSync("git", ["add", "-A"], { cwd: pDirE, env: git });
    execFileSync("git", ["commit", "-qm", "incomplete comment schema"], { cwd: pDirE, env: git });
    const valE = validateProductManifests(pDirE);
    if (!valE.ok) throw new Error("Case E manifest invalid: " + valE.findings.map(f => `${f.file}:${f.line}: ${f.message}`).join("; "));
    if (valE.value === undefined) throw new Error("missing validated manifest");
    const manE = valE.value.manifest;
    const schemaE = buildSchema(graphqlSchemaOf(publishedManifestOf(manE)));
    const contractE = withAssertionContract(withManifestContract(graphContractOf(manE)));
    const ownerE = await createTestDatabaseOwner({ graphContract: contractE });
    try {
      await publishValidatedManifests(ownerE, valE.value);
      await ownerE.transaction("write", async (tx) => {
        await bindTestWriteCapability(tx, contractE);
        await publishGraphDrafts(tx, contractE, {
          vertices: [{ kind: "milestone", key: { name: "M-no-author" }, values: { name: "M-no-author", criterion: "Loads cleanly" }, producer: "fixture", producerVersion: "1" }],
          edges: [],
          removals: [],
        });
      });
      const mE = await ownerE.run(async (tx) => (await readKindAssertions(tx, "vertex", "milestone", ["name"], { contract: contractE }))[0]!.uid);
      const bootRes = await executeGraphql(ownerE, { folder: pDirE, manifests: new Map() }, {
        query: `{ bootstrap { structureRevision language home { id kind template } catalogueTemplate templates { name body } recordTemplates { kind template } ownTemplates { id template } roles roleLeads { role lead } } }`,
      });
      const bootE = ((bootRes.body as { data?: Record<string, unknown> }).data as { bootstrap: Bootstrap }).bootstrap;
      expect(bootE.recordTemplates.find((r) => r.kind === "milestone")?.template).toBe("milestone");
      const composedE = composePage(bootE, { kind: "milestone", id: mE });
      expect(composedE.findings).toEqual([]);
      expect(composedE.sections.some((s) => s.id === "comments")).toBe(false);
      expect(validate(schemaE, parse(composedE.operation))).toEqual([]);
      const pageRes = await executeGraphql(ownerE, { folder: pDirE, manifests: new Map() }, {
        query: composedE.operation,
        variables: composedE.variables,
      });
      expect((pageRes.body as MessageBody).errors).toBeUndefined();
      const splitE = splitResponse(composedE, (pageRes.body as { data?: Record<string, unknown> }).data as Record<string, unknown>);
      expect((splitE["workOverview"] as { totalCount: number }).totalCount).toBe(0);
    } finally {
      await ownerE.close();
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}, 60_000);
