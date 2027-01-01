import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createCompositionResolver } from "../apps/madarch/src/composition.ts";
import { resolveConfiguredDomainPacks } from "../apps/madarch/src/domain-packs.ts";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { defineOperation, operations } from "../packages/contracts/operations/src/index.ts";
import { isRecord } from "../packages/entity-runtime/src/graph.ts";
import {
  compileDomainPack,
  DOMAIN_PACK_FORMAT,
  entityExtensions,
  parseDomainPackArtifactJson,
  parseDomainPackYaml,
  verifyDomainPackArtifact,
  type CompiledDomainPackArtifact,
} from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const PILOT_YAML = path.join(ROOT, "catalog/packs/pilot-sandbox/pack.yaml");
const PILOT_ARTIFACT = path.join(ROOT, "catalog/packs/pilot-sandbox/pack.artifact.json");

function readPilotArtifact(): CompiledDomainPackArtifact {
  return parseDomainPackArtifactJson(fs.readFileSync(PILOT_ARTIFACT, "utf8"));
}

const pilotCreate = defineOperation<{ requestId: string; title: string; summary: string }, { outcome: string }>(
  "pilot-entry.create",
  (raw) => {
    const outcome = isRecord(raw) ? raw["outcome"] : undefined;
    if (typeof outcome !== "string") throw new Error("Invalid pilot create outcome");
    return { outcome };
  },
);
const pilotList = defineOperation<Record<string, never>, { items: { title: string }[] }>("pilot-entry.list", (raw) => {
  const items = isRecord(raw) ? raw["items"] : undefined;
  if (!Array.isArray(items)) throw new Error("Invalid pilot list result");
  return {
    items: items.map((item) => {
      const title = isRecord(item) ? item["title"] : undefined;
      if (typeof title !== "string") throw new Error("Invalid pilot entry title");
      return { title };
    }),
  };
});

function buildComposedPilotKernel(domainPacks: readonly CompiledDomainPackArtifact[]) {
  const host = readHost({}, true, "ws-pilot");
  const runtime = buildRuntimeWiring(host, "memory", false, { domainPacks });
  const entityNames = new Set(runtime.g.providers.map((p) => p.token.name).filter((n) => n.startsWith("entity.")));
  const kernel = createKernel({
    plugins: [...runtime.g.plugins, ...runtime.start.plugins, runtime.ops, runtime.validator],
    interceptServiceCall: runtime.validator.interceptServiceCall,
    inspectExtensions: ({ name }) => (entityNames.has(name) ? entityExtensions : undefined),
    grants: {
      [runtime.validator.manifest.id]: {},
      ...runtime.g.grants,
      ...runtime.start.grants,
      operations: {
        read: [...runtime.g.opReads, ...runtime.start.opReads],
        provide: runtime.opProvides,
      },
    },
  });
  return { host, runtime, kernel };
}

function makeTestResolver() {
  let currentWs = "ws-a";
  const policy = {
    required: new Map([["operations", { en: "Ops", ru: "Оп" }]]),
    available: new Set(["operations", "task", "mcp", "translation"]),
    defaults: new Set(["task"]),
  };
  const enabledByWs = new Map<string, ReadonlySet<string>>([
    ["ws-a", new Set(["operations", "task", "mcp"])],
    ["ws-b", new Set(["operations"])],
  ]);
  const resolver = createCompositionResolver({
    policy,
    serve: true,
    workspaceId: () => currentWs,
    enabledPlugins: (ws) => enabledByWs.get(ws),
  });
  return { resolver, setWs: (ws: string) => (currentWs = ws) };
}

describe("declarative domain pack runtime", () => {
  it("compiles pilot YAML into a deterministic verifiable artifact matching disk", () => {
    const spec = parseDomainPackYaml(fs.readFileSync(PILOT_YAML, "utf8"));
    expect(spec.format).toBe(DOMAIN_PACK_FORMAT);
    expect(spec.id).toBe("pilot-sandbox");
    expect(spec.entities.length).toBe(1);
    const compiled = compileDomainPack(spec);
    const verified = readPilotArtifact();
    expect(verified.digest).toBe(compiled.digest);
  });

  it("rejects tampered artifacts and invalid YAML specs", () => {
    const artifact = readPilotArtifact();
    expect(() => verifyDomainPackArtifact({ ...artifact, version: "9.9.9" })).toThrow(/digest mismatch/i);
    expect(() => verifyDomainPackArtifact({ ...artifact, digest: "not-a-sha256" })).toThrow(/malformed sha256/i);
    expect(() => parseDomainPackYaml("format: wrong/v0\nid: bad\nversion: 1.0.0\nentities: []")).toThrow(/format/i);
    expect(() => parseDomainPackYaml(`${fs.readFileSync(PILOT_YAML, "utf8")}\nunexpectedKey: true\n`)).toThrow(
      /unexpected key/i,
    );
  });

  it("rejects declarations missing required structural fields such as kind before compilation", () => {
    const withoutKind = fs.readFileSync(PILOT_YAML, "utf8").replace(/^\s*kind:.*\n/m, "");
    expect(() => parseDomainPackYaml(withoutKind)).toThrow(/schema\.kind/i);
    const artifact = readPilotArtifact();
    const entity = artifact.entities[0];
    if (!entity) throw new Error("Missing pilot entity");
    const broken = { ...entity.schema, kind: " " };
    const compileMalformed = () =>
      compileDomainPack({
        format: DOMAIN_PACK_FORMAT,
        id: artifact.id,
        version: artifact.version,
        entities: [{ id: entity.id, schema: broken }],
      });
    expect(compileMalformed).toThrow(/schema\.kind/i);
  });
});

it("preserves validation order for pack roots and artifacts", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const artifact = compileDomainPack(spec);
  expect(() => parseDomainPackYaml(yaml, () => [])).toThrow("Invalid domain pack: expected object");
  expect(() => parseDomainPackYaml(yaml, () => ({ format: false, extra: true }))).toThrow('unexpected key "extra"');
  expect(() => parseDomainPackYaml(yaml, () => ({ ...spec, description: 42, requiresPacks: false }))).toThrow(
    "Invalid domain pack description: expected string",
  );
  expect(() => verifyDomainPackArtifact([])).toThrow("Invalid domain pack artifact: expected object");
  expect(() => verifyDomainPackArtifact({ extra: true })).toThrow("missing or malformed sha256 digest");
  expect(() => verifyDomainPackArtifact({ ...artifact, format: false, extra: true })).toThrow('unexpected key "extra"');
});

it("normalizes dependency IDs and rejects missing or repeated entries", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const input = parseDomainPackYaml(yaml);
  const parseDependencies = (requiresPacks: readonly string[]) =>
    parseDomainPackYaml(yaml, () => ({ ...input, requiresPacks }));
  expect(parseDependencies(["zeta", "alpha"]).requiresPacks).toEqual(["alpha", "zeta"]);
  expect(() => parseDependencies(["alpha", "alpha"])).toThrow(/duplicate id/);
  expect(() => parseDependencies(["Not-an-id"])).toThrow(/requiresPacks item/);
  expect(() => parseDependencies(new Array<string>(1))).toThrow(/requiresPacks item/);
});

it("reports the index of missing or invalid entity entries", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const entities = [...spec.entities];
  entities.length += 1;
  expect(() => parseDomainPackYaml(yaml, () => ({ ...spec, entities }))).toThrow(
    "Invalid domain pack entity at index 1: expected object",
  );
  expect(() => parseDomainPackYaml(yaml, () => ({ ...spec, entities: [{ id: 42, legacyId: false }] }))).toThrow(
    "Invalid domain pack entity[0].id",
  );
});

it("validates domain pack schema flags without coercion", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const entity = spec.entities[0];
  if (!entity) throw new Error("Missing pilot entity");
  const parseFlags = (flags: object) =>
    parseDomainPackYaml(yaml, () => ({ ...spec, entities: [{ ...entity, schema: { ...entity.schema, ...flags } }] }));
  const flags = { dag: "root", deletable: true, batching: false };
  expect(parseFlags(flags).entities[0]?.schema).toMatchObject(flags);
  expect(() => parseFlags({ dag: true })).toThrow(/schema\.dag/);
  expect(() => parseFlags({ deletable: "true" })).toThrow(/schema\.deletable/);
  expect(() => parseFlags({ batching: 0 })).toThrow(/schema\.batching/);
});

it("validates field flags without coercion and reports the first invalid flag", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const entity = spec.entities[0];
  if (!entity) throw new Error("Missing pilot entity");
  const field = entity.schema.fields[entity.schema.titleField];
  const parseFlags = (flags: object) => {
    const fields = { ...entity.schema.fields, [entity.schema.titleField]: { ...field, ...flags } };
    return parseDomainPackYaml(yaml, () => ({
      ...spec,
      entities: [{ ...entity, schema: { ...entity.schema, fields } }],
    }));
  };
  const flags = { nullable: false, technical: true };
  expect(parseFlags(flags).entities[0]?.schema.fields[entity.schema.titleField]).toMatchObject(flags);
  expect(() => parseFlags({ nullable: "false", technical: false })).toThrow(/\.nullable: must be a boolean/);
  expect(() => parseFlags({ translatable: false })).toThrow(/\.translatable: must be true/);
  expect(() => parseFlags({ technical: null })).toThrow(/\.technical: must be true/);
});

it("reports schema identity issues before optional settings and fields", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const entity = spec.entities[0];
  if (!entity) throw new Error("Missing pilot entity");
  const check = (patch: object) =>
    parseDomainPackYaml(yaml, () => ({ ...spec, entities: [{ ...entity, schema: { ...entity.schema, ...patch } }] }));
  expect(() => check({ prefix: "other", catalogId: null })).toThrow(/schema\.prefix "other" must match id/);
  expect(() => check({ kind: "two words", title: null })).toThrow(/schema\.kind must not contain whitespace/);
  expect(() => check({ summaryField: " ", dag: false })).toThrow(/schema\.summaryField: must be a non-empty string/);
  expect(() => check({ idPrefix: 4, fields: null })).toThrow(/schema\.idPrefix: must be a non-empty string/);
});

it("validates field declarations and both relation direction lists", () => {
  const yaml = fs.readFileSync(PILOT_YAML, "utf8");
  const spec = parseDomainPackYaml(yaml);
  const entity = spec.entities[0];
  if (!entity) throw new Error("Missing pilot entity");
  const check = (patch: object) =>
    parseDomainPackYaml(yaml, () => ({ ...spec, entities: [{ ...entity, schema: { ...entity.schema, ...patch } }] }));
  expect(() => check({ fields: {} })).toThrow(/schema\.fields must be a non-empty object/);
  expect(() => check({ fields: { title: [] } })).toThrow(/schema\.fields\.title: must be an object/);
  expect(() => check({ fields: { title: { type: " ", nullable: "true" } } })).toThrow(
    /title\.type: must be a non-empty string/,
  );
  expect(() => check({ relations: { out: [] } })).toThrow(/schema\.relations must have "out" and "in" arrays/);
  expect(() => check({ relations: { out: [1], in: [] } })).toThrow(/Invalid relations/);
});

describe("domain pack configuration", () => {
  it("resolves configured domain packs from MADARCH_DOMAIN_PACKS", () => {
    expect(resolveConfiguredDomainPacks({})).toEqual([]);
    const resolved = resolveConfiguredDomainPacks({ MADARCH_DOMAIN_PACKS: "pilot-sandbox" });
    expect(resolved.length).toBe(1);
    expect(resolved[0]?.id).toBe("pilot-sandbox");
    expect(() => resolveConfiguredDomainPacks({ MADARCH_DOMAIN_PACKS: "does-not-exist" })).toThrow(
      /unknown domain pack/i,
    );
  });
});

describe("pilot domain pack standard composition boot", () => {
  it("boots the pilot artifact through buildRuntimeWiring with the real contract validator", async () => {
    const configured = resolveConfiguredDomainPacks({ MADARCH_DOMAIN_PACKS: "pilot-sandbox" });
    const { host, runtime, kernel } = buildComposedPilotKernel(configured);
    await kernel.start();
    try {
      expect(kernel.health().ready).toBe(true);
      expect(runtime.composition.isEnabled("ws-pilot", "pilot-entry")).toBe(true);
      expect(host.current().permissions).toContain("pilot-entry.read");
      expect(host.current().permissions).toContain("pilot-entry.write");
      await kernel.use(operations, async (api) => {
        const created = await pilotCreate.call(api, {
          requestId: "req-1",
          title: "First pilot record",
          summary: "Loaded via standard composition and contract validator",
        });
        expect(created.outcome).toBe("committed");

        const listed = await pilotList.call(api, {});
        expect(listed.items.length).toBe(1);
        expect(listed.items[0]?.title).toBe("First pilot record");

        let invalidRejected = false;
        try {
          await api.invoke(pilotCreate.name, {
            requestId: "req-bad",
            summary: "Missing required title",
          });
        } catch {
          invalidRejected = true;
        }
        expect(invalidRejected).toBe(true);
      });
    } finally {
      await kernel.stop();
    }
  });
});

describe("unified composition resolver", () => {
  it("resolves host permissions, operation visibility, and web slot/template gates from one owner", () => {
    const { resolver, setWs } = makeTestResolver();
    expect(resolver.isEnabled("ws-a", "task")).toBe(true);
    expect(resolver.web.isMcpEnabled()).toBe(true);
    expect(resolver.host.permissions("ws-a")).toContain("task.read");
    const visA = resolver.host.operationVisibility(
      new Map([
        ["task", "task"],
        ["translation", "translation"],
      ]),
      new Set(),
      "ws-a",
    );
    expect(visA("task", "task.list")).toBe(true);
    expect(visA("task", "task.translation.get")).toBe(false);
    setWs("ws-b");
    expect(resolver.web.isMcpEnabled()).toBe(false);
    expect(resolver.web.isUiSlotEnabled("entity.task.ui")).toBe(false);
    expect(resolver.web.activeTemplate("product-management")).toBeUndefined();
    expect(resolver.host.permissions("ws-b")).not.toContain("task.read");
  });
});
