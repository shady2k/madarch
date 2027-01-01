import { assertEntityModel, type RegisteredEntityDefinition } from "../packages/entity-runtime/src/index.ts";
import { compileEntityModel, presets } from "../apps/madarch/src/entities.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { checkEntityDag, loadEntityDagDeclarations, validateEntityDag } from "../gates/entity-dag.ts";
import { checkGroundingPolicy } from "../packages/entity-runtime/src/grounding.ts";
import { normalizeEntityRelations } from "../packages/entity-runtime/src/entity-relations.ts";

const root = { kind: "a", file: "a.ts", mode: "root", relations: [], parents: [] };
const child = {
  kind: "b",
  file: "b.ts",
  mode: "dependencies",
  relations: ["parent"],
  parents: [{ relation: "parent", targets: ["a"] }],
};
void test("entity dependency gate checks all plugins", () => {
  assert.deepEqual(checkEntityDag(), []);
});
void test("entity dependency gate rejects missing DAG declarations", () => {
  assert.deepEqual(validateEntityDag([root, child]), []);
  assert.match(validateEntityDag([{ ...root, mode: undefined }])[0]?.message ?? "", /Declare root/);
});

void test("grounding blocks are dependencies and cannot ground statements recursively", () => {
  const statement = { ...root, kind: "statement", in: ["has-statement"], sources: ["w3c.prov-o.2013"] };
  const owner = { ...root, kind: "owner", out: ["has-statement"], hasGroundingBlocks: true };
  const messages = (items: Parameters<typeof validateEntityDag>[0]) =>
    validateEntityDag(items)
      .map(({ message }) => message)
      .join("\n");

  assert.match(messages([owner, statement]), /grounding\.blocks.*dag: "root"/);
  const dependent = { ...owner, mode: "dependencies" };
  assert.deepEqual(validateEntityDag([dependent, statement]), []);
  assert.match(messages([dependent]), /Unknown target: statement/);
  assert.match(messages([{ ...statement, hasGroundingBlocks: true }]), /statement cannot declare/);
});

void test("runtime rejects nonempty grounding blocks on statements and roots", () => {
  const schema = {
    fields: { text: { type: "text" } },
    grounding: { blocks: [{ field: "text", kind: "field" }] },
  } as const;
  assert.throws(() => {
    checkGroundingPolicy({ ...schema, prefix: "statement" });
  }, /statement cannot declare/);
  assert.throws(() => {
    checkGroundingPolicy({ ...schema, prefix: "note", dag: "root" });
  }, /conflicts with dag/);
  assert.doesNotThrow(() => {
    checkGroundingPolicy({ ...schema, prefix: "note", dag: "dependencies" });
  });
  assert.doesNotThrow(() => {
    checkGroundingPolicy({ ...schema, dag: "root", grounding: { blocks: [] } });
  });
});

void test("entity dependency gate rejects unknown targets and undeclared dependencies", () => {
  assert.match(validateEntityDag([child])[0]?.message ?? "", /Unknown target/);
  assert.match(validateEntityDag([root, { ...child, relations: [] }])[0]?.message ?? "", /Undeclared relation/);
});

void test("entity dependency gate rejects broken directions and duplicate relations", () => {
  const dup = { ...root, out: ["rel", "rel"] };
  assert.match(validateEntityDag([dup])[0]?.message ?? "", /Duplicate out relation: rel/);

  const badOut = { ...root, out: ["links"], endpoints: { links: { from: ["other"], to: ["target"] } } };
  assert.match(validateEntityDag([badOut])[0]?.message ?? "", /Broken out direction for links/);

  const badIn = { ...root, in: ["links"], endpoints: { links: { from: ["other"], to: ["target"] } } };
  assert.match(validateEntityDag([badIn])[0]?.message ?? "", /Broken in direction for links/);
});

void test("entity dependency gate rejects incompatible keyEdge inverses", () => {
  const edgeChild = {
    ...child,
    out: ["parent"],
    keyEdge: { relationType: "parent", side: "from", target: "a" },
  };
  const missingInverse = validateEntityDag([{ ...root, in: [] }, edgeChild]);
  assert.match(missingInverse[0]?.message ?? "", /Broken keyEdge inverse: a\.relations\.in missing parent/);

  const wrongEp = { ...root, in: ["parent"], endpoints: { parent: { from: ["other"], to: ["a"] } } };
  assert.match(validateEntityDag([wrongEp, edgeChild])[0]?.message ?? "", /Incompatible keyEdge endpoints/);

  const validOwner = { ...root, in: ["parent"], endpoints: { parent: { from: ["b"], to: ["a"] } } };
  assert.deepEqual(validateEntityDag([validOwner, edgeChild]), []);
});

void test("entity dependency gate rejects breaking feature -> requirement / use-case bridge declarations", () => {
  const real = loadEntityDagDeclarations();
  assert.deepEqual(validateEntityDag(real), []);

  const withoutFeatureOut = real.map((d) =>
    d.kind === "feature" ? { ...d, out: (d.out ?? []).filter((r) => r !== "implements") } : d,
  );
  assert.match(
    validateEntityDag(withoutFeatureOut)
      .map((v) => v.message)
      .join("\n"),
    /Broken bridge: feature\.relations\.out missing implements for feature -> requirement/,
  );

  const withoutUseCaseIn = real.map((d) =>
    d.kind === "use-case" ? { ...d, in: (d.in ?? []).filter((r) => r !== "implements") } : d,
  );
  assert.match(
    validateEntityDag(withoutUseCaseIn)
      .map((v) => v.message)
      .join("\n"),
    /Broken bridge: use-case\.relations\.in missing implements for feature -> use-case/,
  );

  const withoutRequirementIn = real.map((d) =>
    d.kind === "requirement" ? { ...d, in: (d.in ?? []).filter((r) => r !== "implements") } : d,
  );
  assert.match(
    validateEntityDag(withoutRequirementIn)
      .map((v) => v.message)
      .join("\n"),
    /Broken bridge: requirement\.relations\.in missing implements for feature -> requirement/,
  );
});

void test("entity dependency gate rejects incompatible feature bridge endpoints", () => {
  const real = loadEntityDagDeclarations();
  const withoutFeatureEndpoint = real.map((d) =>
    d.kind === "requirement"
      ? { ...d, endpoints: { ...d.endpoints, implements: { from: ["task"], to: ["requirement"] } } }
      : d,
  );
  assert.match(
    validateEntityDag(withoutFeatureEndpoint)
      .map((v) => v.message)
      .join("\n"),
    /Incompatible bridge endpoints on requirement for implements: expected feature -> requirement/,
  );
});

void test("entity dependency gate requires both sides of the ADR bridge", () => {
  const real = loadEntityDagDeclarations();
  const withoutSysAdrIn = real.map((d) =>
    d.kind === "software-system" ? { ...d, in: (d.in ?? []).filter((r) => r !== "doc.adr-system") } : d,
  );
  assert.match(
    validateEntityDag(withoutSysAdrIn)
      .map((v) => v.message)
      .join("\n"),
    /Broken bridge: software-system\.relations\.in missing doc\.adr-system for adr -> software-system/,
  );

  const withoutAdrOut = real.map((d) =>
    d.kind === "adr" ? { ...d, out: (d.out ?? []).filter((r) => r !== "doc.adr-system") } : d,
  );
  assert.match(
    validateEntityDag(withoutAdrOut)
      .map((v) => v.message)
      .join("\n"),
    /Broken bridge: adr\.relations\.out missing doc\.adr-system for adr -> software-system/,
  );
});

void test("requires registered and unique sources for migrated catalog types", () => {
  for (const kind of ["note", "open-question", "idea", "research"]) {
    assert.match(validateEntityDag([{ ...root, kind }])[0]?.message ?? "", /Declare at least one catalog source/);
  }
});

void test("rejects empty, duplicate and unknown source references", () => {
  const id = "madarch.internal.entity-catalog";
  const note = { ...root, kind: "note" };
  assert.match(validateEntityDag([{ ...note, sources: [] }])[0]?.message ?? "", /Declare at least one catalog source/);
  assert.match(validateEntityDag([{ ...note, sources: [id, id] }])[0]?.message ?? "", /Duplicate catalog source/);
  assert.match(
    validateEntityDag([{ ...root, sources: ["unregistered"] }])[0]?.message ?? "",
    /Unknown catalog source: unregistered/,
  );
  assert.deepEqual(validateEntityDag([{ ...note, sources: [id] }]), []);
});

for (const [from, relation, to] of [
  ["user-story", "forPersona", "persona"],
  ["test-case", "checks", "acceptance-criterion"],
] as const) {
  void test(`requires both declarations for ${relation}`, () => {
    const source = { ...root, kind: from, out: [relation], sources: [`istqb.glossary.${from}`] };
    const target = { ...root, kind: to, in: [relation], sources: ["istqb.glossary.acceptance-criteria"] };

    assert.deepEqual(validateEntityDag([source, target]), []);
    assert.match(validateEntityDag([{ ...source, out: [] }, target])[0]?.message ?? "", /relations\.out missing/);
    assert.match(validateEntityDag([source, { ...target, in: [] }])[0]?.message ?? "", /relations\.in missing/);
  });
}

void test("gate checks that fill-only targets exist", () => {
  const fill = {
    ...child,
    kind: "a",
    parents: [{ relation: "parent", targets: ["b"], fillOnly: true }],
  };
  assert.deepEqual(validateEntityDag([fill, child]), []);
  assert.match(validateEntityDag([fill])[0]?.message ?? "", /Unknown target: b/);
});

void test("normalizes direction and derives inverse from the same relation", () => {
  const declaration = {
    ...child,
    endpoints: { parent: { from: ["b"], to: ["a"] } },
  };
  const { outgoing, inverse } = normalizeEntityRelations([root, declaration]);
  assert.deepEqual(outgoing.get("b"), [{ from: "b", to: "a", relation: "parent", class: "owner/manual" }]);
  assert.strictEqual(inverse.get("a")?.[0], outgoing.get("b")?.[0]);
});

void test("entity dependency gate rejects missing dag or sources on user-journey and real schemas", () => {
  const real = loadEntityDagDeclarations();
  assert.deepEqual(validateEntityDag(real, { requireAllSources: true }), []);

  const noDag = real.map((d) => (d.kind === "user-journey" ? { ...d, mode: undefined } : d));
  assert.match(
    validateEntityDag(noDag)
      .map((v) => v.message)
      .join("\n"),
    /Declare root or dependencies explicitly/,
  );

  const noSources = real.map((d) => (d.kind === "user-journey" ? { ...d, sources: undefined } : d));
  assert.match(
    validateEntityDag(noSources)
      .map((v) => v.message)
      .join("\n"),
    /Declare at least one catalog source/,
  );

  assert.match(
    validateEntityDag([{ ...root, kind: "new-entity" }], { requireAllSources: true })
      .map((v) => v.message)
      .join("\n"),
    /Declare at least one catalog source/,
  );
});

void test("compiled presets are closed over their active entity dependencies", () => {
  const model = compileEntityModel();
  for (const preset of presets.values()) model.validateSelection(new Set(preset.pluginIds));
  assert.throws(() => {
    model.validateSelection(new Set(["requirement"]));
  }, /Unknown target/);
});

const definition = (prefix: string): RegisteredEntityDefinition => ({
  prefix,
  kind: prefix,
  fields: {},
  relations: { out: [], in: [] },
});
const keyEdge = (target: string) => ({ target, role: "owner", side: "from" as const, relationType: "belongs-to" });

void test("runtime compiler rejects cycles and missing key or grounding targets", () => {
  const a = { ...definition("a"), keyEdge: keyEdge("b") };
  assert.throws(() => {
    assertEntityModel([a, { ...definition("b"), keyEdge: keyEdge("a") }]);
  }, /Dependency cycle/);
  assert.throws(() => {
    assertEntityModel([a]);
  }, /Unknown target: b/);
  const relation = { relation: "ref", targets: ["b"], count: 1, requiredFor: ["active"] as const };
  assert.throws(() => {
    assertEntityModel([
      {
        ...definition("a"),
        relations: { out: ["has-statement"], in: [] },
        grounding: { blocks: [], requiredRelations: [relation] },
      },
    ]);
  }, /Unknown target: b/);
});

void test("runtime compiler rejects missing grounding links and unreachable publication", () => {
  const a = definition("a");
  assert.throws(() => {
    assertEntityModel([{ ...a, grounding: { blocks: [] } }]);
  }, /missing has-statement/);
  assert.throws(() => {
    assertEntityModel([
      {
        ...a,
        fields: ["status"],
        statuses: ["draft"],
        relations: { out: ["has-statement"], in: [] },
        grounding: { blocks: [], publication: { values: ["published"] } },
      },
    ]);
  }, /Published state is unreachable/);
});

const lifecycleRule = (target: string, requirePublished = false) => ({
  relation: "ref",
  targets: [target],
  count: 1,
  requiredFor: ["active"] as const,
  ...(requirePublished ? { requirePublished: true as const } : {}),
});
const lifecycleEntity = (
  prefix: string,
  rules: NonNullable<RegisteredEntityDefinition["grounding"]>["requiredRelations"],
) => ({
  ...definition(prefix),
  fields: { status: { type: "value-set-value", values: ["draft", "active"] } } as const,
  relations: { out: ["has-statement", "ref"], in: ["ref"] },
  grounding: { blocks: [], ...(rules && { requiredRelations: rules }) },
});

void test("publication and fill prerequisites may refer to records that depend on each other at different phases", () => {
  const parent = lifecycleEntity("parent", [lifecycleRule("child", true)]);
  const child = { ...lifecycleEntity("child", []), keyEdge: keyEdge("parent") };
  const fillOnly = { ...keyEdge("child"), optional: true as const, requiredForFill: true as const };
  assert.doesNotThrow(() => {
    assertEntityModel([child, { ...parent, keyEdge: fillOnly }]);
  });
});

void test("mutual plain references are publishable, unlike mutually required published references", () => {
  assert.doesNotThrow(() => {
    assertEntityModel([lifecycleEntity("a", [lifecycleRule("b")]), lifecycleEntity("b", [lifecycleRule("a")])]);
  });
  assert.throws(() => {
    assertEntityModel([
      lifecycleEntity("a", [lifecycleRule("b", true)]),
      lifecycleEntity("b", [lifecycleRule("a", true)]),
    ]);
  }, /a: Published state is unreachable[\s\S]*b: Published state is unreachable/);
});

void test("fill prerequisites reject an unpublished target only when publication is required", () => {
  const target = {
    ...lifecycleEntity("draft-only", []),
    fields: { status: { type: "value-set-value", values: ["draft"] } } as const,
  };
  const filler = lifecycleEntity("filler", [{ ...lifecycleRule("draft-only", true), requiredFor: ["fill"] }]);
  assert.throws(() => {
    assertEntityModel([filler, target]);
  }, /filler: Fill prerequisites are unreachable/);
});
