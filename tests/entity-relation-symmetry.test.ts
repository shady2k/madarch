import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { pathToFileURL } from "node:url";
import type { EntitySchema, RelationRules } from "../packages/entity-runtime/src/schema.ts";

type EntityRuleShape = { readonly prefix: string; readonly relations: RelationRules };
type EndpointPair = readonly [readonly string[], readonly string[]];
const COMMON_RELATION_TYPES = new Set(["partOf", "contains", "hasPart", "implements"]);
// statement.relation.link intentionally keeps the legacy component -> statement has-statement path
// (plugins/entity/statement/src/write-policy.ts, tests/block-plugin.test.ts), so statement omits
// endpoints declared by block. Keep this omission explicit and narrow.
const LEGACY_ENDPOINT_OMISSIONS = new Set(["statement.in:has-statement"]);

async function loadEntityRules(): Promise<EntityRuleShape[]> {
  const entityRoot = resolve(import.meta.dirname, "..", "plugins", "entity");
  const names = readdirSync(entityRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const rules: EntityRuleShape[] = [];
  for (const name of names) {
    const schemaFile = join(entityRoot, name, "src", "schema.ts");
    if (existsSync(schemaFile)) {
      const mod = (await import(pathToFileURL(schemaFile).href)) as { schema?: EntitySchema };
      if (mod.schema) rules.push({ prefix: mod.schema.prefix, relations: mod.schema.relations });
      continue;
    }
    const storeFile = join(entityRoot, name, "src", "store.ts");
    if (!existsSync(storeFile)) continue;
    const mod = (await import(pathToFileURL(storeFile).href)) as { RELATION_RULES?: RelationRules };
    if (mod.RELATION_RULES) rules.push({ prefix: name, relations: mod.RELATION_RULES });
  }
  return rules;
}

const endpointsAllow = (endpoint: EndpointPair, froms: readonly string[], tos: readonly string[]): boolean =>
  froms.every((type) => endpoint[0].includes(type)) && tos.every((type) => endpoint[1].includes(type));

function exactPeerGap(
  peer: EntityRuleShape,
  relation: string,
  declaredBy: string,
  targets: readonly string[],
): string | undefined | null {
  const peerExact = peer.relations.exact?.filter((edge) => edge.relation === relation);
  if (!peerExact?.length) return null;
  return targets.every((target) => peerExact.some((edge) => edge.to === target))
    ? undefined
    : `${peer.prefix}.out ${relation} exact targets differ (declared by ${declaredBy})`;
}

function peerGap(
  peer: EntityRuleShape,
  relation: string,
  declaredBy: string,
  endpoint: EndpointPair,
  type: string,
  side: "out" | "in",
): string | undefined {
  if (side === "out") {
    const exactGap = exactPeerGap(peer, relation, declaredBy, endpoint[1]);
    if (exactGap !== null) return exactGap;
  }
  const peerEndpoint = peer.relations.endpoints?.[relation];
  if (!peerEndpoint) {
    return LEGACY_ENDPOINT_OMISSIONS.has(`${peer.prefix}.${side}:${relation}`)
      ? undefined
      : `${peer.prefix}.${side} ${relation} lacks endpoints (declared by ${declaredBy})`;
  }
  const allowed =
    side === "out"
      ? endpointsAllow(peerEndpoint, [type], endpoint[1])
      : endpointsAllow(peerEndpoint, endpoint[0], [type]);
  return allowed ? undefined : `${peer.prefix}.${side} ${relation} endpoints differ (declared by ${declaredBy})`;
}

function endpointGaps(
  byPrefix: ReadonlyMap<string, EntityRuleShape>,
  relation: string,
  declaredBy: string,
  endpoint: EndpointPair,
  types: readonly string[],
  side: "out" | "in",
): string[] {
  const gaps: string[] = [];
  for (const type of types) {
    const peer = byPrefix.get(type);
    if (!peer || !peer.relations[side].includes(relation)) continue;
    const gap = peerGap(peer, relation, declaredBy, endpoint, type, side);
    if (gap) gaps.push(gap);
  }
  return gaps;
}

async function assertEndpointSymmetry(): Promise<void> {
  const rules = await loadEntityRules();
  assert.ok(rules.length >= 54, `expected all entity schema rules, got ${String(rules.length)}`);
  const byPrefix = new Map(rules.map((rule) => [rule.prefix, rule]));
  const asymmetric = rules.flatMap((rule) =>
    Object.entries(rule.relations.endpoints ?? {})
      .filter(([relation]) => !COMMON_RELATION_TYPES.has(relation))
      .flatMap(([relation, endpoint]) => [
        ...(rule.relations.in.includes(relation)
          ? endpointGaps(byPrefix, relation, rule.prefix, [endpoint[0], [rule.prefix]], endpoint[0], "out")
          : []),
        ...(rule.relations.out.includes(relation)
          ? endpointGaps(byPrefix, relation, rule.prefix, [[rule.prefix], endpoint[1]], endpoint[1], "in")
          : []),
      ]),
  );
  assert.deepEqual(asymmetric, [], `asymmetric endpoint declarations: ${asymmetric.join(", ")}`);
}

void it("requires symmetric endpoints for typed domain relations", assertEndpointSymmetry);
