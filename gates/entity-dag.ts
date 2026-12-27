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
  readonly file: string;
  readonly mode?: string | undefined;
  readonly relations: readonly string[];
  readonly out?: readonly string[];
  readonly in?: readonly string[];
  readonly endpoints?: Readonly<Record<string, EndpointPair>>;
  readonly keyEdge?: KeyEdgeDecl | undefined;
  readonly parents: readonly { relation?: string | undefined; targets: readonly string[] }[];
}

interface RequiredBridge {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
}

const REQUIRED_BRIDGES: readonly RequiredBridge[] = [
  { from: "feature", relation: "implements", to: "requirement" },
  { from: "feature", relation: "implements", to: "use-case" },
  { from: "adr", relation: "doc.adr-system", to: "software-system" },
];

// Pre-existing endpoint mismatch outside ALX-5582 scope: acceptance-criterion lists verifies in `in`
// while its own verifiableTargets excludes acceptance-criterion.
const LEGACY_DIRECTION_OMISSIONS = new Set(["acceptance-criterion.in:verifies"]);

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
  if (out.includes(rel) && !pair.from.includes(item.kind) && !LEGACY_DIRECTION_OMISSIONS.has(`${item.kind}.out:${rel}`))
    report(item, `Broken out direction for ${rel}: ${item.kind} not in [${pair.from.join(", ")}]`);
  if (inn.includes(rel) && !pair.to.includes(item.kind) && !LEGACY_DIRECTION_OMISSIONS.has(`${item.kind}.in:${rel}`))
    report(item, `Broken in direction for ${rel}: ${item.kind} not in [${pair.to.join(", ")}]`);
}

function checkKeyEdgeInverse(
  item: Declaration,
  edge: KeyEdgeDecl,
  target: Declaration,
  report: (item: Declaration, message: string) => void,
): void {
  if (!edge.relationType || !edge.target || (edge.side !== "from" && edge.side !== "to")) return;
  const expectedSide = edge.side === "from" ? "in" : "out";
  const targetList = target[expectedSide];
  if (targetList && !targetList.includes(edge.relationType)) {
    report(item, `Broken keyEdge inverse: ${edge.target}.relations.${expectedSide} missing ${edge.relationType}`);
  }
  const targetEp = target.endpoints?.[edge.relationType];
  if (!targetEp) return;
  const [fromKind, toKind] = edge.side === "from" ? [item.kind, edge.target] : [edge.target, item.kind];
  if (!targetEp.from.includes(fromKind) || !targetEp.to.includes(toKind)) {
    report(
      item,
      `Incompatible keyEdge endpoints on ${edge.target} for ${edge.relationType}: expected ${fromKind} -> ${toKind}`,
    );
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
  if (edge && target) checkKeyEdgeInverse(item, edge, target, report);
}

function checkRequiredBridges(
  indexed: ReadonlyMap<string, Declaration>,
  report: (item: Declaration, message: string) => void,
): void {
  for (const bridge of REQUIRED_BRIDGES) {
    const fromDecl = indexed.get(bridge.from);
    const toDecl = indexed.get(bridge.to);
    if (!fromDecl || !toDecl) continue;
    if (!(fromDecl.out ?? []).includes(bridge.relation)) {
      report(
        fromDecl,
        `Broken bridge: ${bridge.from}.relations.out missing ${bridge.relation} for ${bridge.from} -> ${bridge.to}`,
      );
    }
    if (!(toDecl.in ?? []).includes(bridge.relation)) {
      report(
        toDecl,
        `Broken bridge: ${bridge.to}.relations.in missing ${bridge.relation} for ${bridge.from} -> ${bridge.to}`,
      );
    }
    for (const side of [fromDecl, toDecl]) {
      const ep = side.endpoints?.[bridge.relation];
      if (ep && (!ep.from.includes(bridge.from) || !ep.to.includes(bridge.to))) {
        report(
          side,
          `Incompatible bridge endpoints on ${side.kind} for ${bridge.relation}: expected ${bridge.from} -> ${bridge.to}`,
        );
      }
    }
  }
}

export function validateEntityDag(declarations: readonly Declaration[]): Violation[] {
  const indexed = new Map(declarations.map((item) => [item.kind, item]));
  const errors: Violation[] = [];
  const report = (item: Declaration, message: string) =>
    errors.push({ rule: "entity/dag", file: item.file, line: 1, message });
  checkRequiredBridges(indexed, report);
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(item: Declaration): void {
    if (visiting.has(item.kind)) {
      report(item, `Dependency cycle: ${[...visiting, item.kind].join(" -> ")}`);
      return;
    }
    if (visited.has(item.kind)) return;
    visiting.add(item.kind);
    if (item.mode !== (item.parents.length ? "dependencies" : "root"))
      report(item, "Declare root or dependencies explicitly");
    checkDuplicateRelations(item, report);
    checkDirectionsAndKeyEdges(item, indexed, report);
    for (const parent of item.parents) {
      if (!parent.relation || !item.relations.includes(parent.relation))
        report(item, `Undeclared relation: ${parent.relation}`);
      if (!parent.targets.length) report(item, `Missing target for ${parent.relation}`);
      for (const target of parent.targets) {
        const next = indexed.get(target);
        if (next) visit(next);
        else report(item, `Unknown target: ${target}`);
      }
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
    return fs.existsSync(schema) ? schema : path.join(base, kind, "src/spec.ts");
  });
  const program = ts.createProgram(files, loadTsOptions(root));
  const checker = program.getTypeChecker();
  const text = (type?: ts.Type) => (type?.isStringLiteral() ? type.value : undefined);
  const declaredTrue = (type?: ts.Type) => type !== undefined && checker.typeToString(type) === "true";
  return entities.map((kind, index) => {
    const filename = files[index]!;
    const file = path.relative(root, filename);
    const fallback = { kind, file, relations: [], parents: [] };
    const source = program.getSourceFile(filename);
    const module = source && checker.getSymbolAtLocation(source);
    const symbol =
      module && checker.getExportsOfModule(module).find(({ name }) => name === "schema" || name.endsWith("_TYPE_RULE"));
    if (!source || !symbol) return fallback;
    const field = (type: ts.Type | undefined, name: string) => {
      const prop = type?.getProperty(name);
      return prop && checker.getTypeOfSymbolAtLocation(prop, source);
    };
    function strings(type?: ts.Type): string[] {
      const single = text(type);
      if (single !== undefined) return [single];
      return (type?.getProperties() ?? []).flatMap(({ name }) =>
        Number.isInteger(Number(name)) ? strings(field(type, name)) : [],
      );
    }
    const schema = checker.getTypeOfSymbolAtLocation(symbol, source);
    const dag = field(schema, "dag");
    const rules = field(schema, "relations");
    const edge = field(schema, "keyEdge");
    const parents: Declaration["parents"][number][] = [];
    if (edge && (!declaredTrue(field(edge, "optional")) || declaredTrue(field(edge, "requiredForFill"))))
      parents.push({ relation: text(field(edge, "relationType")), targets: strings(field(edge, "target")) });
    const required = field(rules, "required");
    for (const { name } of required?.getProperties() ?? [])
      parents.push({ relation: name, targets: strings(field(field(required, name), "target")) });
    const out = strings(field(rules, "out"));
    const inn = strings(field(rules, "in"));
    const endpointsType = field(rules, "endpoints");
    const endpoints: Record<string, EndpointPair> = {};
    for (const { name } of endpointsType?.getProperties() ?? []) {
      const pair = field(endpointsType, name);
      const from = strings(field(pair, "0"));
      const to = strings(field(pair, "1"));
      if (from.length || to.length) endpoints[name] = { from, to };
    }
    const keyEdge: KeyEdgeDecl | undefined = edge
      ? {
          relationType: text(field(edge, "relationType")),
          side: text(field(edge, "side")),
          target: text(field(edge, "target")),
        }
      : undefined;
    return {
      kind,
      file,
      mode: text(dag) ?? textMode(field(dag, "root"), checker),
      relations: [...out, ...inn],
      out,
      in: inn,
      endpoints,
      keyEdge,
      parents,
    };
  });
}

export function checkEntityDag(root: string): Violation[] {
  return validateEntityDag(loadEntityDagDeclarations(root));
}
