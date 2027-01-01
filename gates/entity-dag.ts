import { BLOCK_GROUNDING_DEPENDENCY, blockGroundingConflict } from "../packages/entity-runtime/src/grounding.ts";
import { normalizeEntityRelations } from "../packages/entity-runtime/src/entity-relations.ts";
import { catalogSources } from "../packages/entity-runtime/src/catalog-sources.ts";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { loadTsOptions, type Violation } from "./scan.ts";

interface EndpointPair {
  readonly from: readonly string[];
  readonly to: readonly string[];
}

interface KeyEdgeDecl {
  readonly relationType?: string | undefined;
  readonly side?: string | undefined;
  readonly target?: string | undefined;
}

export interface Declaration {
  readonly kind: string;
  readonly sources?: readonly string[] | undefined;
  readonly file: string;
  readonly mode?: string | undefined;
  readonly hasGroundingBlocks?: boolean;
  readonly hasGrounding?: boolean | undefined;
  readonly relations: readonly string[];
  readonly out?: readonly string[];
  readonly in?: readonly string[];
  readonly endpoints?: Readonly<Record<string, EndpointPair>>;
  readonly keyEdge?: KeyEdgeDecl | undefined;
  readonly parents: readonly {
    relation?: string | undefined;
    targets: readonly string[];
    fillOnly?: boolean;
  }[];
}

interface RequiredBridge {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
}

const REQUIRED_BRIDGES: readonly RequiredBridge[] = [
  { from: "feature", relation: "implements", to: "requirement" },
  { from: "feature", relation: "implements", to: "use-case" },
  { from: "user-story", relation: "forPersona", to: "persona" },
  { from: "test-case", relation: "checks", to: "acceptance-criterion" },
  { from: "adr", relation: "doc.adr-system", to: "software-system" },
  { from: "screen", relation: "supports", to: "use-case" },
  { from: "screen", relation: "usesComponent", to: "ui-component" },
  { from: "ui-component", relation: "realises", to: "file" },
  { from: "ui-component", relation: "realises", to: "module" },
  { from: "review-finding", relation: "targets", to: "file" },
  { from: "feature", relation: "inMilestone", to: "milestone" },
  { from: "pull-request", relation: "implements", to: "task" },
  { from: "pull-request", relation: "contains", to: "commit" },
  { from: "deployment", relation: "deploysRelease", to: "release" },
  { from: "deployment", relation: "deploysCommit", to: "commit" },
  { from: "rule", relation: "based-on", to: "adr" },
  { from: "rule", relation: "enforced-by", to: "file" },
  { from: "rule", relation: "enforced-by", to: "symbol" },
  { from: "rule", relation: "partOf", to: "milestone" },
  { from: "open-question", relation: "resolved-by", to: "adr" },
  { from: "open-question", relation: "owned-by", to: "person" },
  { from: "open-question", relation: "affects", to: "milestone" },
  { from: "open-question", relation: "affects", to: "requirement" },
  { from: "open-question", relation: "affects", to: "adr" },
  { from: "open-question", relation: "affects", to: "component" },
  { from: "open-question", relation: "affects", to: "task" },
  { from: "open-question", relation: "partOf", to: "milestone" },
  { from: "acceptance-criterion", relation: "verifies", to: "requirement" },
  { from: "acceptance-criterion", relation: "verifies", to: "use-case" },
  { from: "acceptance-criterion", relation: "verifies", to: "rule" },
  { from: "acceptance-criterion", relation: "verifies", to: "statement" },
  { from: "acceptance-criterion", relation: "verifies", to: "adr" },
  { from: "acceptance-criterion", relation: "verifies", to: "task" },
  { from: "acceptance-criterion", relation: "verifies", to: "milestone" },
  { from: "acceptance-criterion", relation: "verifies", to: "component" },
  { from: "acceptance-criterion", relation: "verifies", to: "contract" },
  { from: "acceptance-criterion", relation: "verifies", to: "api-operation" },
  { from: "acceptance-criterion", relation: "verifies", to: "service" },
  { from: "acceptance-criterion", relation: "verifies", to: "module" },
  { from: "role", relation: "partOf", to: "product" },
  { from: "role", relation: "partOf", to: "software-system" },
  { from: "role", relation: "partOf", to: "organization" },
  { from: "persona", relation: "partOf", to: "product" },
  { from: "persona", relation: "partOf", to: "software-system" },
  { from: "persona", relation: "partOf", to: "organization" },
  { from: "requirement", relation: "partOf", to: "feature" },
  { from: "use-case", relation: "partOf", to: "feature" },
  { from: "task", relation: "partOf", to: "feature" },
  { from: "user-journey", relation: "primaryActor", to: "role" },
  { from: "user-journey", relation: "primaryActor", to: "persona" },
  { from: "user-journey", relation: "journey-use-case", to: "use-case" },
  { from: "user-journey", relation: "partOf", to: "product" },
  { from: "module", relation: "code.module-repository", to: "repository" },
  { from: "bounded-context", relation: "ddd.context-domain", to: "domain" },
  { from: "service", relation: "service-system", to: "software-system" },
  { from: "milestone", relation: "milestone-product", to: "product" },
  { from: "known-issue", relation: "known-issue-scope", to: "product" },
  { from: "known-issue", relation: "known-issue-scope", to: "software-system" },
];

function checkDuplicateRelations(item: Declaration, report: (item: Declaration, message: string) => void): void {
  for (const side of ["out", "in"] as const) {
    const list = item[side];
    if (!list) continue;
    const seen = new Set<string>();
    for (const rel of list) {
      if (seen.has(rel)) report(item, `Duplicate ${side} relation: ${rel}`);
      seen.add(rel);
    }
  }
}

function checkEndpointDirection(
  item: Declaration,
  rel: string,
  pair: EndpointPair,
  report: (item: Declaration, message: string) => void,
): void {
  const out = item.out ?? [];
  const inn = item.in ?? [];
  if (out.includes(rel) && !pair.from.includes(item.kind))
    report(item, `Broken out direction for ${rel}: ${item.kind} not in [${pair.from.join(", ")}]`);
  if (inn.includes(rel) && !pair.to.includes(item.kind))
    report(item, `Broken in direction for ${rel}: ${item.kind} not in [${pair.to.join(", ")}]`);
}

function matchesEndpoints(pair: EndpointPair, from: string, to: string): boolean {
  return pair.from.includes(from) && pair.to.includes(to);
}

function checkKeyEdgeInverse(
  item: Declaration,
  relation: string,
  side: string | undefined,
  target: Declaration,
  report: (item: Declaration, message: string) => void,
): void {
  if (side !== "from" && side !== "to") return;
  const expectedSide = side === "from" ? "in" : "out";
  const targetList = target[expectedSide];
  if (targetList?.includes(relation) === false) {
    report(item, `Broken keyEdge inverse: ${target.kind}.relations.${expectedSide} missing ${relation}`);
  }
  const targetEp = target.endpoints?.[relation];
  if (targetEp) checkInverseEndpoints(item, relation, side, target.kind, targetEp, report);
}

function checkInverseEndpoints(
  item: Declaration,
  relation: string,
  side: "from" | "to",
  target: string,
  pair: EndpointPair,
  report: (item: Declaration, message: string) => void,
): void {
  const [fromKind, toKind] = side === "from" ? [item.kind, target] : [target, item.kind];
  if (!matchesEndpoints(pair, fromKind, toKind)) {
    report(item, `Incompatible keyEdge endpoints on ${target} for ${relation}: expected ${fromKind} -> ${toKind}`);
  }
}

function checkDirectionsAndKeyEdges(
  item: Declaration,
  indexed: ReadonlyMap<string, Declaration>,
  report: (item: Declaration, message: string) => void,
): void {
  for (const [rel, pair] of Object.entries(item.endpoints ?? {})) checkEndpointDirection(item, rel, pair, report);
  const edge = item.keyEdge;
  const target = edge?.target ? indexed.get(edge.target) : undefined;
  if (edge?.relationType && target) checkKeyEdgeInverse(item, edge.relationType, edge.side, target, report);
}

function checkRequiredBridges(
  indexed: ReadonlyMap<string, Declaration>,
  report: (item: Declaration, message: string) => void,
): void {
  for (const bridge of REQUIRED_BRIDGES) {
    const fromDecl = indexed.get(bridge.from);
    const toDecl = indexed.get(bridge.to);
    if (!fromDecl || !toDecl) continue;
    checkBridgeSide(bridge, fromDecl, "out", report);
    checkBridgeSide(bridge, toDecl, "in", report);
  }
}

function checkBridgeSide(
  bridge: RequiredBridge,
  item: Declaration,
  direction: "out" | "in",
  report: (item: Declaration, message: string) => void,
): void {
  const { from, to, relation } = bridge;
  if (!item[direction]?.includes(relation)) {
    report(item, `Broken bridge: ${item.kind}.relations.${direction} missing ${relation} for ${from} -> ${to}`);
  }
  const pair = item.endpoints?.[relation];
  if (pair && !matchesEndpoints(pair, from, to)) {
    report(item, `Incompatible bridge endpoints on ${item.kind} for ${relation}: expected ${from} -> ${to}`);
  }
}

function checkParent(
  item: Declaration,
  parent: Declaration["parents"][number],
  report: (item: Declaration, message: string) => void,
): void {
  const relation = parent.relation ?? "undefined";
  if (!parent.relation || !item.relations.includes(relation)) report(item, `Undeclared relation: ${relation}`);
  if (!parent.targets.length) report(item, `Missing target for ${relation}`);
}

function checkDeclaration(
  item: Declaration,
  indexed: ReadonlyMap<string, Declaration>,
  report: (item: Declaration, message: string) => void,
): void {
  checkGroundingDeclaration(item, report);
  if (item.mode !== (item.parents.length || item.hasGroundingBlocks ? "dependencies" : "root"))
    report(item, "Declare root or dependencies explicitly");
  checkDuplicateRelations(item, report);
  checkDirectionsAndKeyEdges(item, indexed, report);
}

function checkGroundingDeclaration(item: Declaration, report: (item: Declaration, message: string) => void): void {
  const conflict = item.hasGroundingBlocks ? blockGroundingConflict(item.kind, item.mode) : undefined;
  if (conflict) report(item, conflict);
  if (item.hasGrounding && !item.out?.includes(BLOCK_GROUNDING_DEPENDENCY.relation))
    report(item, "Schema declares grounding but relations.out is missing has-statement");
}

const SOURCE_REQUIRED_TYPES = new Set([
  "note",
  "open-question",
  "idea",
  "research",
  "block",
  "data-collection",
  "data-query",
  "saved-view",
  "handoff",
  "rule-check",
  "statement",
  "requirement",
  "use-case",
  "role",
  "user-story",
  "acceptance-criterion",
  "persona",
  "screen",
  "feature",
  "task",
  "test-case",
  "test-result",
  "defect",
  "state-machine",
  "state",
  "transition",
  "state-event",
  "repository",
  "commit",
  "pull-request",
  "directory",
  "file",
  "module",
  "service",
  "symbol",
  "runtime-scenario",
  "scenario-step",
  "crosscutting-concept",
  "component",
  "external-system",
  "software-system",
  "host",
  "ci-job",
  "ci-workflow",
  "deployment",
  "release",
  "environment",
  "database",
  "table",
  "api-operation",
  "contract",
  "organization",
  "team",
  "person",
  "domain",
  "product",
  "bounded-context",
  "incident",
  "known-issue",
  "risk",
  "technical-debt",
  "goal",
  "milestone",
  "review-finding",
  "practice",
  "design-frame",
  "ui-component",
  "document",
  "technology",
  "skill",
  "hypothesis",
  "account",
  "adr",
  "diagram",
  "glossary-term",
  "rule",
  "user-journey",
]);

const requiresSources = (item: Declaration, requireAll: boolean) => requireAll || SOURCE_REQUIRED_TYPES.has(item.kind);

function validateSourceIds(
  item: Declaration,
  sources: readonly string[],
  report: (item: Declaration, message: string) => void,
): void {
  if (new Set(sources).size !== sources.length) report(item, "Duplicate catalog source");
  for (const id of sources) {
    if (!Object.hasOwn(catalogSources, id)) report(item, `Unknown catalog source: ${id}`);
  }
}

function checkSources(
  item: Declaration,
  report: (item: Declaration, message: string) => void,
  requireAllSources = false,
): void {
  const { sources } = item;
  if (!sources && !requiresSources(item, requireAllSources)) return;
  if (!sources?.length) {
    report(item, "Declare at least one catalog source");
    return;
  }
  validateSourceIds(item, sources, report);
}

export function validateEntityDag(
  declarations: readonly Declaration[],
  options?: { readonly requireAllSources?: boolean },
): Violation[] {
  const indexed = new Map(declarations.map((item) => [item.kind, item]));
  const errors: Violation[] = [];
  const report = (item: Declaration, message: string) =>
    errors.push({ rule: "entity/dag", file: item.file, line: 1, message });
  checkRequiredBridges(indexed, report);
  declarations.forEach((item) => {
    checkSources(item, report, options?.requireAllSources === true);
  });
  const { relation, target } = BLOCK_GROUNDING_DEPENDENCY;
  const { outgoing } = normalizeEntityRelations(
    declarations.map((item) =>
      item.hasGroundingBlocks ? { ...item, parents: [...item.parents, { relation, targets: [target] }] } : item,
    ),
  );
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(item: Declaration): void {
    if (visiting.has(item.kind)) {
      report(item, `Dependency cycle: ${[...visiting, item.kind].join(" -> ")}`);
      return;
    }
    if (visited.has(item.kind)) return;
    visiting.add(item.kind);
    checkDeclaration(item, indexed, report);
    for (const parent of item.parents) checkParent(item, parent, report);
    for (const edge of (outgoing.get(item.kind) ?? []).filter((relation) => relation.class !== "trace")) {
      const next = indexed.get(edge.to);
      if (!next) report(item, `Unknown target: ${edge.to}`);
      else if (edge.class !== "fill-only") visit(next);
    }
    visiting.delete(item.kind);
    visited.add(item.kind);
  }
  declarations.forEach(visit);
  return errors;
}

function textMode(type: ts.Type | undefined, checker: ts.TypeChecker) {
  if (!type) return undefined;
  const value = checker.typeToString(type);
  return value === "true" ? "root" : value === "false" ? "dependencies" : undefined;
}

export function loadEntityDagDeclarations(root: string): Declaration[] {
  const base = path.join(root, "plugins/entity");
  if (!fs.existsSync(base)) return [];
  const entities = fs.readdirSync(base).filter((kind) => fs.existsSync(path.join(base, kind, "package.json")));
  const files = entities.map((kind) => {
    const schema = path.join(base, kind, "src/schema.ts");
    return { kind, filename: fs.existsSync(schema) ? schema : path.join(base, kind, "src/spec.ts") };
  });
  const program = ts.createProgram(
    files.map(({ filename }) => filename),
    loadTsOptions(root),
  );
  const checker = program.getTypeChecker();
  return files.map(({ kind, filename }) =>
    readDeclaration(kind, path.relative(root, filename), program.getSourceFile(filename), checker),
  );
}

type ReadField = (type: ts.Type | undefined, name: string) => ts.Type | undefined;
type ReadStrings = (type?: ts.Type) => string[];

function text(type?: ts.Type): string | undefined {
  return type?.isStringLiteral() ? type.value : undefined;
}

function readKeyEdge(edge: ts.Type | undefined, field: ReadField): KeyEdgeDecl | undefined {
  if (!edge) return undefined;
  return {
    relationType: text(field(edge, "relationType")),
    side: text(field(edge, "side")),
    target: text(field(edge, "target")),
  };
}

function readEndpoints(
  type: ts.Type | undefined,
  field: ReadField,
  strings: ReadStrings,
): Record<string, EndpointPair> {
  const endpoints: Record<string, EndpointPair> = {};
  for (const { name } of type?.getProperties() ?? []) {
    const pair = field(type, name);
    const from = strings(field(pair, "0"));
    const to = strings(field(pair, "1"));
    if (from.length || to.length) endpoints[name] = { from, to };
  }
  return endpoints;
}

function readParents(
  edge: ts.Type | undefined,
  required: ts.Type | undefined,
  field: ReadField,
  strings: ReadStrings,
  checker: ts.TypeChecker,
): Declaration["parents"] {
  const declaredTrue = (type?: ts.Type) => type !== undefined && checker.typeToString(type) === "true";
  const parents: Declaration["parents"][number][] = [];
  const fillOnly = declaredTrue(field(edge, "optional"));
  if (edge && (!fillOnly || declaredTrue(field(edge, "requiredForFill"))))
    parents.push({
      relation: text(field(edge, "relationType")),
      targets: strings(field(edge, "target")),
      fillOnly,
    });
  for (const { name } of required?.getProperties() ?? [])
    parents.push({ relation: name, targets: strings(field(field(required, name), "target")) });
  return parents;
}

function readStrings(type: ts.Type | undefined, field: ReadField): string[] {
  const single = text(type);
  if (single !== undefined) return [single];
  return (type?.getProperties() ?? []).flatMap(({ name }) =>
    Number.isInteger(Number(name)) ? readStrings(field(type, name), field) : [],
  );
}

function hasGroundingBlocks(grounding: ts.Type | undefined, field: ReadField): boolean {
  const blocks = field(grounding, "blocks");
  const count = field(blocks, "length");
  // A non-tuple array may contain blocks; only a known empty tuple is exempt.
  return Boolean(blocks && !(count?.isNumberLiteral() && count.value === 0));
}

function readEffectiveRelations(
  kind: string,
  hasGrounding: boolean,
  rules: ts.Type | undefined,
  field: ReadField,
  strings: ReadStrings,
) {
  const out = strings(field(rules, "out"));
  const inn = strings(field(rules, "in"));
  const endpoints = readEndpoints(field(rules, "endpoints"), field, strings);
  const { relation, target } = BLOCK_GROUNDING_DEPENDENCY;
  if (!hasGrounding || kind === target) return { out, inn, endpoints };
  const nextOut = out.includes(relation) ? out : [...out, relation];
  const nextEndpoints = Object.hasOwn(endpoints, relation)
    ? endpoints
    : { ...endpoints, [relation]: { from: [kind], to: [target] } };
  return { out: nextOut, inn, endpoints: nextEndpoints };
}

function readDeclaration(
  kind: string,
  file: string,
  source: ts.SourceFile | undefined,
  checker: ts.TypeChecker,
): Declaration {
  const mod = source && checker.getSymbolAtLocation(source);
  const symbol =
    mod && checker.getExportsOfModule(mod).find(({ name }) => name === "schema" || name.endsWith("_TYPE_RULE"));
  if (!source || !symbol) return { kind, file, relations: [], parents: [] };
  const field = (type: ts.Type | undefined, name: string) => {
    const prop = type?.getProperty(name);
    return prop && checker.getTypeOfSymbolAtLocation(prop, source);
  };
  const strings: ReadStrings = (type) => readStrings(type, field);
  const schema = checker.getTypeOfSymbolAtLocation(symbol, source);
  const dag = field(schema, "dag");
  const grounding = field(schema, "grounding");
  const rules = field(schema, "relations");
  const edge = field(schema, "keyEdge");
  const parents = readParents(edge, field(rules, "required"), field, strings, checker);
  const hasGrounding = Boolean(grounding);
  const { out, inn, endpoints } = readEffectiveRelations(kind, hasGrounding, rules, field, strings);
  return {
    kind,
    file,
    sources: field(schema, "sources") ? strings(field(schema, "sources")) : undefined,
    mode: text(dag) ?? textMode(field(dag, "root"), checker),
    hasGrounding,
    hasGroundingBlocks: hasGroundingBlocks(grounding, field),
    relations: [...out, ...inn],
    out,
    in: inn,
    endpoints,
    keyEdge: readKeyEdge(edge, field),
    parents,
  };
}

export function checkEntityDag(root: string): Violation[] {
  return validateEntityDag(loadEntityDagDeclarations(root), { requireAllSources: true });
}
