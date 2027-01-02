import type {
  OperationDescriptor as D,
  OperationInputFields,
  OperationScope,
  OperationSpec,
} from "@madarch/contract-operations";
export type SpecValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly SpecValue[]
  | { readonly [key: string]: SpecValue };
type SpecRecord = Readonly<Record<string, SpecValue>>;
export type OperationBase = { readonly owner: string; readonly prefix: string };
export type CompiledOperation = Pick<OperationSpec, "permission" | "handler"> & {
  universalWrite: OperationSpec["universalWrite"];
  entitySchema: OperationSpec["entitySchema"];
  internalToWorkspace: OperationSpec["internalToWorkspace"];
  eventPurpose: OperationSpec["eventPurpose"];
  scope: OperationScope;
  mode: "read" | "write";
  parse: (i: unknown) => unknown;
  descriptor: D;
  schema: OperationSpec["inputSchema"];
};
const [IDENT_RE, OP_RE] = [/^[a-z][a-z0-9-]*$/, /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*(?:_[a-z0-9][a-z0-9-]*)*)+$/];
const OP_PREFIX = /^([a-z][a-z0-9-]*)\./;
export const assertBindingId = (b: OperationBase): void => {
  if (!IDENT_RE.test(b.owner) || !IDENT_RE.test(b.prefix)) throw new Error(`Invalid provider binding: ${b.owner}`);
};
const assertStr = (v: SpecValue, l: string, n: string, ns = false) => {
  if (typeof v !== "string" || !v.trim() || (ns && /\s/.test(v))) throw new Error(`Invalid operation ${l}: ${n}`);
};
type Compile = (schema: OperationSpec["inputSchema"]) => (input: unknown) => void;
function snapshotInput<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  return structuredClone(value);
}
function compileValidator(spec: OperationSpec, compile?: Compile): CompiledOperation["parse"] {
  const { name, validate } = spec;
  const schema = spec.inputSchema;
  assertSchemaDeclaration(schema, name);
  if (!compile) throw new Error(`Invalid input schema for operation: ${name}; configure a contract validator`);
  const assert = compileDeclaration(name, schema, compile);
  return (input) => {
    const value = snapshotInput(input === undefined && spec.optionalInput ? {} : input);
    assert(value);
    if (validate && !validate(value)) throw new Error(`Input rejected by operation: ${name}`);
    return value;
  };
}
function assertSchemaDeclaration(schema: object, name: string): void {
  if (Object(schema) !== schema || typeof schema === "function" || "parse" in schema) {
    throw new Error(`Invalid input schema for operation: ${name}`);
  }
}
function compileDeclaration(name: string, schema: OperationSpec["inputSchema"], compile: Compile): ReturnType<Compile> {
  try {
    return compile(schema);
  } catch (cause) {
    throw new Error(`Invalid input schema for operation: ${name}; declare it and regenerate standalone validators`, {
      cause,
    });
  }
}
const jsonReplacer = (_k: string, v: SpecValue): SpecValue => {
  if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("Non-JSON value");
  return v;
};
const freeze = (v: SpecValue | object): SpecValue =>
  v !== null && typeof v === "object"
    ? (Object.values(v as SpecRecord).forEach(freeze), Object.freeze(v) as SpecValue)
    : v;
const cloneEx = (name: string, value: SpecValue | object): SpecValue => {
  const raw = JSON.stringify(value, jsonReplacer);
  if (typeof raw !== "string") throw new Error(`Invalid operation inputExample: ${name}`);
  return freeze(JSON.parse(raw) as SpecValue);
};
function dispatchOf(s: OperationSpec): SpecValue {
  return s.dispatch ? cloneEx(s.name, s.dispatch) : undefined;
}
type MutableInputFields = {
  required: string[];
  optional: string[];
  allowed: string[];
  variants?: MutableInputFields[];
};
const isRecord = (value: SpecValue): value is SpecRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const stringList = (value: SpecValue): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const uniqueStrings = (values: readonly string[]): string[] => [...new Set(values)];
const freezeFields = (fields: MutableInputFields): OperationInputFields =>
  Object.freeze({
    required: Object.freeze([...fields.required]),
    optional: Object.freeze([...fields.optional]),
    allowed: Object.freeze([...fields.allowed]),
    ...(fields.variants ? { variants: Object.freeze(fields.variants.map(freezeFields)) } : {}),
  });
const emptyFields = (): MutableInputFields => ({ required: [], optional: [], allowed: [] });
function refTarget(schema: SpecRecord): string | undefined {
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
  return ref.slice(2).split("/").pop() || undefined;
}
function definitionsOf(root: SpecValue): SpecRecord | undefined {
  return isRecord(root) && isRecord(root.definitions) ? root.definitions : undefined;
}
function resolveSchema(schema: SpecValue, root: SpecValue, depth: number): SpecValue {
  if (!isRecord(schema) || depth > 16) return schema;
  const target = refTarget(schema);
  if (!target) return schema;
  const definition = definitionsOf(root)?.[target];
  return definition === undefined ? schema : resolveSchema(definition, root, depth + 1);
}
function isNullSchema(schema: SpecValue): boolean {
  return (
    isRecord(schema) &&
    (schema.type === "null" ||
      (Array.isArray(schema.type) && schema.type.includes("null") && schema.type.every((part) => part === "null")))
  );
}
function objectFields(schema: SpecRecord): MutableInputFields[] {
  if (schema.type !== "object" || !isRecord(schema.properties)) return [emptyFields()];
  const allowed = Object.keys(schema.properties);
  const allowedSet = new Set(allowed);
  const required = uniqueStrings(stringList(schema.required).filter((field) => allowedSet.has(field)));
  const requiredSet = new Set(required);
  return [{ required, optional: allowed.filter((field) => !requiredSet.has(field)), allowed }];
}
function anyOfFields(branches: readonly SpecValue[], root: SpecValue, depth: number): MutableInputFields[] {
  const rawBranches = branches.filter(isRecord);
  const nonNull = rawBranches.filter((branch) => !isNullSchema(resolveSchema(branch, root, depth + 1)));
  const forms = (nonNull.length ? nonNull : rawBranches).flatMap((branch) => fieldForms(branch, root, depth + 1));
  return forms.length ? forms : [emptyFields()];
}
function fieldForms(schema: SpecValue, root: SpecValue = schema, depth = 0): MutableInputFields[] {
  if (depth > 16) return [emptyFields()];
  const resolved = resolveSchema(schema, root, depth);
  if (!isRecord(resolved)) return [emptyFields()];
  return Array.isArray(resolved.anyOf) ? anyOfFields(resolved.anyOf, root, depth) : objectFields(resolved);
}
function inputFieldsOf(schema: SpecValue | object): OperationInputFields {
  const forms = fieldForms(schema as SpecValue);
  const first = forms[0] ?? emptyFields();
  if (forms.length === 1) return freezeFields(first);
  const required = first.required.filter((field) => forms.every((form) => form.required.includes(field)));
  const allowed = uniqueStrings(forms.flatMap((form) => form.allowed));
  const requiredSet = new Set(required);
  return freezeFields({
    required,
    optional: allowed.filter((field) => !requiredSet.has(field)),
    allowed,
    variants: forms,
  });
}
function registeredEntityKind(s: OperationSpec): string | undefined {
  const kind = s.entityKind?.trim();
  const prefix = OP_PREFIX.exec(s.name)?.[1];
  if (!kind || !prefix) return undefined;
  const local = kind.slice(kind.lastIndexOf(".") + 1);
  return [kind, local, s.entityType?.trim()].includes(prefix) ? kind : undefined;
}
const operationMode = (s: OperationSpec) => s.mode ?? "read";
function buildDescriptor(b: OperationBase, s: OperationSpec): D {
  if (s.inputDescription !== undefined) assertStr(s.inputDescription, "inputDescription", s.name);
  if (s.entityKind !== undefined) assertStr(s.entityKind, "entityKind", s.name, true);
  if (s.entityType !== undefined) assertStr(s.entityType, "entityType", s.name);
  const ex = s.inputExample === undefined ? undefined : cloneEx(s.name, s.inputExample);
  const col = s.collection && s.mode !== "write" ? cloneEx(s.name, s.collection) : undefined;
  const loc = s.locales === undefined ? undefined : cloneEx(s.name, s.locales);
  const registeredKind = registeredEntityKind(s);
  const optional = {
    entityKind: s.entityKind,
    entityType: s.entityType,
    registeredEntityKind: registeredKind,
    objectRole: s.objectRole,
    inputDescription: s.inputDescription,
    inputExample: ex,
    collection: col,
    locales: loc,
    dispatch: dispatchOf(s),
  };
  const present = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined));
  return Object.freeze({
    name: s.name,
    owner: b.owner,
    description: s.description,
    mode: operationMode(s),
    inputSchema: cloneEx(s.name, s.inputSchema) as OperationSpec["inputSchema"],
    ...present,
    inputFields: inputFieldsOf(s.inputSchema),
  });
}
const hasExplicitInvalid = (value: SpecValue, allowed: readonly string[]): boolean =>
  value !== undefined && (typeof value !== "string" || !allowed.includes(value));
function checkExplicitRoleFields(s: OperationSpec): void {
  if (hasExplicitInvalid(s.mode, ["read", "write"])) throw new Error(`Invalid operation mode: ${s.name}`);
  if (hasExplicitInvalid(s.scope, ["app", "workspace"])) throw new Error(`Invalid operation scope: ${s.name}`);
}
function checkObjectRole(s: OperationSpec, mode: "read" | "write", scope: OperationScope): void {
  const role = s.objectRole;
  if (role === undefined) return;
  checkExplicitRoleFields(s);
  const valid =
    mode === "write" ? role === "save-view" : ["blocks", "rows", "views", "sources"].some((v) => v === role);
  if (!valid || scope !== "workspace" || ((role === "rows" || role === "sources") && !s.entityKind))
    throw new Error(`Invalid object role: ${s.name}`);
}
export function compileSpec(b: OperationBase, s: OperationSpec, compile?: Compile): CompiledOperation {
  if (!s.name.startsWith(`${b.prefix}.`) || !OP_RE.test(s.name)) throw new Error(`Invalid operation name: ${s.name}`);
  assertStr(s.description, "description", s.name);
  assertStr(s.permission, "permission", s.name, true);
  if (typeof s.handler !== "function") throw new Error(`Invalid operation handler: ${s.name}`);
  const scope: SpecValue = s.scope ?? "workspace";
  if (scope !== "app" && scope !== "workspace") throw new Error(`Invalid operation scope: ${s.name}`);
  const mode = s.mode === "write" ? "write" : "read";
  checkObjectRole(s, mode, scope);
  const parse = compileValidator(s, compile);
  const descriptor = buildDescriptor(b, s);
  return Object.freeze({
    permission: s.permission,
    universalWrite: s.universalWrite,
    entitySchema: s.entitySchema,
    internalToWorkspace: s.internalToWorkspace,
    eventPurpose: s.eventPurpose,
    scope,
    mode,
    parse,
    schema: s.inputSchema,
    handler: s.handler,
    descriptor,
  });
}
