import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { loadTsOptions, type Violation } from "./scan.ts";

interface Declaration {
  readonly kind: string;
  readonly file: string;
  readonly mode?: string | undefined;
  readonly relations: readonly string[];
  readonly parents: readonly { relation?: string | undefined; targets: readonly string[] }[];
}

export function validateEntityDag(declarations: readonly Declaration[]): Violation[] {
  const indexed = new Map(declarations.map((item) => [item.kind, item]));
  const errors: Violation[] = [];
  const report = (item: Declaration, message: string) =>
    errors.push({ rule: "entity/dag", file: item.file, line: 1, message });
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

export function checkEntityDag(root: string): Violation[] {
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
  return validateEntityDag(
    entities.map((kind, index) => {
      const filename = files[index]!;
      const file = path.relative(root, filename);
      const fallback = { kind, file, relations: [], parents: [] };
      const source = program.getSourceFile(filename);
      const module = source && checker.getSymbolAtLocation(source);
      const symbol =
        module &&
        checker.getExportsOfModule(module).find(({ name }) => name === "schema" || name.endsWith("_TYPE_RULE"));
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
      return {
        kind,
        file,
        mode: text(dag) ?? textMode(field(dag, "root"), checker),
        relations: [...strings(field(rules, "out")), ...strings(field(rules, "in"))],
        parents,
      };
    }),
  );
}
