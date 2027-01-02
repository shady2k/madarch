import { isJsonArray, isJsonObject, readOwnData, type JsonData, type RawJsonInput } from "./json-data.ts";

type IssueParams = {
  readonly missingProperty?: string;
  readonly additionalProperty?: string;
  readonly type?: string | readonly string[];
  readonly limit?: number;
};
type ValidationError = {
  readonly instancePath: string;
  readonly keyword: string;
  readonly params: IssueParams;
  readonly schemaPath: string;
};

type PathSegment = string | number;
export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly expected?: string;
  readonly received?: string;
  readonly message: string;
  readonly fix: string;
}
type IssueContext = {
  readonly input: JsonData;
  readonly rawSegments: readonly string[];
  readonly segments: readonly PathSegment[];
  readonly path: string;
  readonly label: string;
  readonly declaredNames?: ReadonlySet<string> | undefined;
};
type IssueBuilder = (context: IssueContext, keyword: string, params: IssueParams) => ValidationIssue;
type Copy = { readonly message: string; readonly fix: string };

const MAX_ISSUES = 20;
export const MAX_RAW_ERRORS = 200;
const MAX_SEGMENT_LENGTH = 64;
const MAX_TEXT_LENGTH = 240;
const MAX_SCHEMA_DEPTH = 32;
const ARRAY_INDEX_RE = /^(0|[1-9][0-9]*)$/;
const SAFE_FIELD_RE = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;
const SENSITIVE_FIELD_RE = /(password|passwd|secret|token|api[-_]?key|auth|cookie|credential)/i;
const ALLOWED_TYPE_RE = /^[a-z| -]+$/;
const CALLER_ISSUES_SYMBOL = Symbol.for("madarch.callerValidationIssues");
const SCHEMA_MAP_KEYS = new Set(["properties", "definitions", "$defs", "dependentSchemas", "patternProperties"]);
const SCHEMA_NAME_ARRAY_KEYS = new Set(["required"]);
const SCHEMA_NESTED_KEYS = new Set(["items", "additionalProperties", "not", "if", "then", "else", "contains"]);
const SCHEMA_LIST_KEYS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);

function collectStrings(value: JsonData | undefined, out: Set<string>): void {
  if (!isJsonArray(value)) return;
  for (const item of value) {
    if (typeof item === "string") out.add(item);
  }
}

function collectProperties(value: JsonData | undefined, out: Set<string>, seen: Set<object>, depth: number): void {
  if (!isJsonObject(value)) return;
  for (const [name, child] of Object.entries(value)) {
    out.add(name);
    walkSchemaNames(child, out, seen, depth + 1);
  }
}

function collectDependentRequired(value: JsonData | undefined, out: Set<string>): void {
  if (!isJsonObject(value)) return;
  for (const [name, deps] of Object.entries(value)) {
    out.add(name);
    collectStrings(deps, out);
  }
}

function collectMapChildren(value: JsonData | undefined, out: Set<string>, seen: Set<object>, depth: number): void {
  if (!isJsonObject(value)) return;
  for (const child of Object.values(value)) walkSchemaNames(child, out, seen, depth + 1);
}

function collectListChildren(value: JsonData | undefined, out: Set<string>, seen: Set<object>, depth: number): void {
  if (!isJsonArray(value)) return;
  for (const item of value) walkSchemaNames(item, out, seen, depth + 1);
}

function walkSchemaEntry(
  key: string,
  value: JsonData | undefined,
  out: Set<string>,
  seen: Set<object>,
  depth: number,
): void {
  if (key === "properties") {
    collectProperties(value, out, seen, depth);
  } else if (key === "dependentRequired") {
    collectDependentRequired(value, out);
  } else if (SCHEMA_NAME_ARRAY_KEYS.has(key)) {
    collectStrings(value, out);
  } else if (SCHEMA_MAP_KEYS.has(key)) {
    collectMapChildren(value, out, seen, depth);
  } else if (SCHEMA_LIST_KEYS.has(key)) {
    collectListChildren(value, out, seen, depth);
  } else if (SCHEMA_NESTED_KEYS.has(key)) {
    walkSchemaNames(value, out, seen, depth + 1);
  }
}

function walkSchemaNames(node: JsonData | undefined, out: Set<string>, seen: Set<object>, depth: number): void {
  if (!node || typeof node !== "object" || depth > MAX_SCHEMA_DEPTH || seen.has(node)) return;
  seen.add(node);
  if (isJsonArray(node)) {
    for (const item of node) walkSchemaNames(item, out, seen, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    walkSchemaEntry(key, value, out, seen, depth);
  }
}

export function collectDeclaredPropertyNames(schema: JsonData): ReadonlySet<string> {
  const names = new Set<string>();
  walkSchemaNames(schema, names, new Set<object>(), 0);
  return names;
}

function text(value: string | undefined, fallback = ""): string {
  return value?.trim().slice(0, MAX_TEXT_LENGTH) || fallback;
}

function jsonType(value: JsonData | undefined): string {
  if (value === null) return "null";
  return isJsonArray(value) ? "array" : typeof value;
}

function pointerSegments(raw: string): readonly string[] {
  if (!raw.startsWith("/")) return [];
  return raw
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function safeSegment(segment: string, declaredNames?: ReadonlySet<string>): string {
  if (declaredNames && !declaredNames.has(segment)) return "<field>";
  return SAFE_FIELD_RE.test(segment) && segment.length <= MAX_SEGMENT_LENGTH ? segment : "<field>";
}

function formatPath(segments: readonly PathSegment[], declaredNames?: ReadonlySet<string>): string {
  let path = "$";
  for (const segment of segments) {
    if (typeof segment === "number") path += `[${String(segment)}]`;
    else {
      const safe = safeSegment(segment, declaredNames);
      path += /^[A-Za-z_$]/.test(safe) ? `.${safe}` : `[${JSON.stringify(safe)}]`;
    }
  }
  return path;
}

function segmentsForPath(segments: readonly string[], extra?: string): readonly PathSegment[] {
  const normalized = (raw: string): PathSegment =>
    ARRAY_INDEX_RE.test(raw) ? Math.min(Number(raw), 2 ** 31 - 1) : raw;
  return [...segments.map(normalized), ...(extra === undefined ? [] : [normalized(extra)])];
}

function arrayStep(current: readonly JsonData[], raw: string): JsonData | undefined {
  if (!ARRAY_INDEX_RE.test(raw)) return undefined;
  const index = Number(raw);
  return Number.isSafeInteger(index) && index < current.length ? current[index] : undefined;
}

function valueAt(input: JsonData, segments: readonly string[]): JsonData | undefined {
  let current: JsonData | undefined = input;
  for (const raw of segments) {
    if (isJsonArray(current)) current = arrayStep(current, raw);
    else if (isJsonObject(current) && Object.hasOwn(current, raw)) current = current[raw];
    else return undefined;
  }
  return current;
}

function expectedType(params: IssueParams): string {
  const raw = params.type;
  const parts = typeof raw === "string" ? [raw] : (raw ?? []);
  const types = parts.map((part) => text(part)).filter((part) => ALLOWED_TYPE_RE.test(part));
  return types.length ? types.join(" or ") : "valid value";
}

function fieldLabel(segments: readonly PathSegment[], declaredNames?: ReadonlySet<string>): string {
  const last = segments.at(-1);
  if (last === undefined) return "$";
  return typeof last === "number" ? `[${String(last)}]` : safeSegment(last, declaredNames);
}

function baseIssue(
  path: string,
  code: string,
  message: string,
  fix: string,
  expected?: string,
  received?: string,
): ValidationIssue {
  return {
    path: text(path, "$"),
    code: text(code, "validation"),
    ...(expected === undefined ? {} : { expected: text(expected, "valid value") }),
    ...(received === undefined ? {} : { received: text(received, "value") }),
    message: text(message, "invalid value"),
    fix: text(fix, "correct the input and try again"),
  };
}

function issueContext(input: JsonData, error: ValidationError, declaredNames?: ReadonlySet<string>): IssueContext {
  const rawSegments = pointerSegments(error.instancePath);
  const segments = segmentsForPath(rawSegments);
  return {
    input,
    rawSegments,
    segments,
    path: formatPath(segments, declaredNames),
    label: fieldLabel(segments, declaredNames),
    declaredNames,
  };
}

function requiredIssue(context: IssueContext, params: IssueParams): ValidationIssue {
  const missing = text(params.missingProperty, "<field>");
  const field = safeSegment(missing);
  return baseIssue(
    formatPath(
      segmentsForPath(context.rawSegments, missing),
      context.declaredNames ? new Set([...context.declaredNames, field]) : undefined,
    ),
    "required",
    `missing required field "${field}"`,
    `add the required field "${field}"`,
    "present",
  );
}

function formatJsonPointer(segments: readonly PathSegment[]): string {
  if (!segments.length) return "/";
  return `/${segments.map((segment) => String(segment).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}

function safeCallerField(name: string | undefined): string {
  if (!name) return "<field>";
  return SAFE_FIELD_RE.test(name) && name.length <= MAX_SEGMENT_LENGTH && !SENSITIVE_FIELD_RE.test(name)
    ? name
    : "<field>";
}

function schemaNodeAt(schema: JsonData | undefined, schemaPath: string): JsonData | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const trimmed = schemaPath.startsWith("#") ? schemaPath.slice(1) : schemaPath;
  if (!trimmed || trimmed === "/") return schema;
  const segments = pointerSegments(trimmed);
  let current: JsonData | undefined = schema;
  for (const segment of segments) {
    if (isJsonArray(current)) current = arrayStep(current, segment);
    else if (isJsonObject(current) && Object.hasOwn(current, segment)) current = current[segment];
    else return undefined;
  }
  return current;
}

function declaredDiscriminant(branch: JsonData | undefined): { key: string; value: string } | undefined {
  if (!isJsonObject(branch)) return undefined;
  const props = branch["properties"];
  if (!isJsonObject(props)) return undefined;
  for (const [key, def] of Object.entries(props)) {
    if (!isJsonObject(def)) continue;
    if (typeof def["const"] === "string") return { key, value: def["const"] };
    const values = def["enum"];
    if (isJsonArray(values) && values.length === 1 && typeof values[0] === "string") {
      return { key, value: values[0] };
    }
  }
  return undefined;
}

function discriminantMatchesInput(branch: JsonData | undefined, input: JsonData, instancePath: string): boolean {
  const disc = declaredDiscriminant(branch);
  if (!disc) return false;
  const target = valueAt(input, pointerSegments(instancePath));
  return isJsonObject(target) && Object.hasOwn(target, disc.key) && target[disc.key] === disc.value;
}

function branchHint(
  rootSchema: JsonData | undefined,
  error: ValidationError,
  input: JsonData,
): { expected?: string; fixSuffix?: string } {
  const keywordIdx = error.schemaPath.lastIndexOf("/");
  if (keywordIdx <= 0) return {};
  const parentSchema = schemaNodeAt(rootSchema, error.schemaPath.slice(0, keywordIdx));
  if (!isJsonObject(parentSchema)) return {};
  const props = parentSchema["properties"];
  if (!isJsonObject(props)) return {};
  const allowed = Object.keys(props).sort();
  if (!allowed.length) return {};
  const disc = declaredDiscriminant(parentSchema);
  if (disc && discriminantMatchesInput(parentSchema, input, error.instancePath)) {
    const label = `${disc.key}="${disc.value}"`;
    return {
      expected: `allowed for ${label}: ${allowed.join(", ")}`,
      fixSuffix: `; for ${label}, allowed fields are: ${allowed.join(", ")}`,
    };
  }
  return {};
}

function additionalPropertyIssue(
  context: IssueContext,
  params: IssueParams,
  hint: { expected?: string; fixSuffix?: string },
  caller: boolean,
): ValidationIssue {
  const field = caller ? safeCallerField(params.additionalProperty) : "<field>";
  const path = caller
    ? formatJsonPointer([...context.segments, field])
    : formatPath([...context.segments, "<field>"], context.declaredNames);
  const message = caller && field !== "<field>" ? `unknown field "${field}"` : "unknown field";
  const expected = hint.expected ? `declared field (${hint.expected})` : "declared field";
  const fix = `remove the unknown field or use a declared field${hint.fixSuffix ?? ""}`;
  return baseIssue(path, "additionalProperties", message, fix, expected, "unknown field");
}

function typeIssue(context: IssueContext, params: IssueParams): ValidationIssue {
  const expected = expectedType(params);
  const received = jsonType(valueAt(context.input, context.rawSegments));
  const hasField = context.segments.length > 0;
  const fix = hasField
    ? `use a value of type ${expected} for "${context.label}"`
    : `pass a value of type ${expected} as the operation input`;
  return baseIssue(context.path, "type", `expected ${expected}, got ${received}`, fix, expected, received);
}

const ENUM_TYPES = {
  enum: {
    message: (label: string) => `field "${label}" must be one of the allowed values`,
    fix: (label: string) => `choose one of the allowed values for "${label}"`,
    expected: "one of the allowed values",
  },
  const: {
    message: (label: string) => `field "${label}" must use the required value`,
    fix: (label: string) => `use the required value for "${label}"`,
    expected: "required value",
  },
} as const;

function enumCopy(keyword: string): (typeof ENUM_TYPES)[keyof typeof ENUM_TYPES] {
  return keyword === "const" ? ENUM_TYPES.const : ENUM_TYPES.enum;
}

function enumIssue(context: IssueContext, keyword: string): ValidationIssue {
  const copy = enumCopy(keyword);
  const received = jsonType(valueAt(context.input, context.rawSegments));
  return baseIssue(
    context.path,
    keyword,
    copy.message(context.label),
    copy.fix(context.label),
    copy.expected,
    received,
  );
}

function stringLimit(params: IssueParams): string {
  const limit = Number(params.limit);
  return Number.isSafeInteger(limit) && limit >= 0 ? String(limit) : "";
}

const STRING_COPY = {
  pattern: (label: string): Copy & { readonly expected: string } => ({
    message: `field "${label}" does not match the required string format`,
    fix: `use a string in the required format for "${label}"`,
    expected: "string matching the required format",
  }),
  minLength: (label: string, limit: string): Copy & { readonly expected: string } => ({
    message: `field "${label}" is shorter than the minimum length`,
    fix: `use at least ${limit || "the minimum"} characters for "${label}"`,
    expected: `string of at least ${limit || "the minimum"} characters`,
  }),
  maxLength: (label: string, limit: string): Copy & { readonly expected: string } => ({
    message: `field "${label}" is longer than the maximum length`,
    fix: `use at most ${limit || "the maximum"} characters for "${label}"`,
    expected: `string of at most ${limit || "the maximum"} characters`,
  }),
} satisfies Record<string, (label: string, limit: string) => Copy & { readonly expected: string }>;

function stringIssue(context: IssueContext, keyword: string, params: IssueParams): ValidationIssue {
  const make = Object.hasOwn(STRING_COPY, keyword) ? STRING_COPY[keyword as keyof typeof STRING_COPY] : undefined;
  const copy = make
    ? make(context.label, stringLimit(params))
    : {
        message: `field "${context.label}" is not a valid string`,
        fix: `fix "${context.label}"`,
        expected: "valid string",
      };
  return baseIssue(context.path, keyword, copy.message, copy.fix, copy.expected, "string");
}

const ITEM_COPY = {
  minItems: (label: string, limit: string): Copy & { readonly expected: string } => ({
    message: `field "${label}" has fewer items than allowed`,
    fix: `add items so "${label}" has at least ${limit || "the minimum"} items`,
    expected: `array with at least ${limit || "the minimum"} items`,
  }),
  maxItems: (label: string, limit: string): Copy & { readonly expected: string } => ({
    message: `field "${label}" has more items than allowed`,
    fix: `remove items so "${label}" has at most ${limit || "the maximum"} items`,
    expected: `array with at most ${limit || "the maximum"} items`,
  }),
} satisfies Record<string, (label: string, limit: string) => Copy & { readonly expected: string }>;

function itemsIssue(context: IssueContext, keyword: string, params: IssueParams): ValidationIssue {
  const make = Object.hasOwn(ITEM_COPY, keyword) ? ITEM_COPY[keyword as keyof typeof ITEM_COPY] : undefined;
  const copy = make
    ? make(context.label, stringLimit(params))
    : {
        message: `field "${context.label}" is not a valid array`,
        fix: `fix "${context.label}"`,
        expected: "valid array",
      };
  return baseIssue(context.path, keyword, copy.message, copy.fix, copy.expected, "array");
}

const NUMBER_EXPECTED: Readonly<Record<string, string>> = {
  minimum: "number at or above the minimum",
  maximum: "number at or below the maximum",
  exclusiveMinimum: "number above the minimum",
  exclusiveMaximum: "number below the maximum",
  multipleOf: "number that is a valid multiple",
};

function numberIssue(context: IssueContext, keyword: string): ValidationIssue {
  const expected = NUMBER_EXPECTED[keyword] ?? "valid number";
  const received = jsonType(valueAt(context.input, context.rawSegments));
  return baseIssue(
    context.path,
    keyword,
    `field "${context.label}" is outside the allowed numeric range`,
    `use a ${expected} for "${context.label}"`,
    expected,
    received,
  );
}

function defaultIssue(context: IssueContext, keyword: string): ValidationIssue {
  return baseIssue(
    context.path,
    keyword,
    `field "${context.label}" failed ${keyword} validation`,
    `correct the value at ${context.path}`,
    "valid value",
  );
}

const ISSUE_BUILDERS: Readonly<Record<string, IssueBuilder>> = {
  required: (context, _keyword, params) => requiredIssue(context, params),
  additionalProperties: (context, _keyword, params) => additionalPropertyIssue(context, params, {}, false),
  type: (context, _keyword, params) => typeIssue(context, params),
  enum: (context, keyword) => enumIssue(context, keyword),
  const: (context, keyword) => enumIssue(context, keyword),
  pattern: (context, keyword, params) => stringIssue(context, keyword, params),
  minLength: (context, keyword, params) => stringIssue(context, keyword, params),
  maxLength: (context, keyword, params) => stringIssue(context, keyword, params),
  minItems: (context, keyword, params) => itemsIssue(context, keyword, params),
  maxItems: (context, keyword, params) => itemsIssue(context, keyword, params),
  minimum: (context, keyword) => numberIssue(context, keyword),
  maximum: (context, keyword) => numberIssue(context, keyword),
  exclusiveMinimum: (context, keyword) => numberIssue(context, keyword),
  exclusiveMaximum: (context, keyword) => numberIssue(context, keyword),
  multipleOf: (context, keyword) => numberIssue(context, keyword),
};

function issueForAjvError(
  input: JsonData,
  error: ValidationError,
  declaredNames?: ReadonlySet<string>,
  rootSchema?: JsonData,
  caller = false,
): ValidationIssue {
  const keyword = text(error.keyword, "validation");
  const context = issueContext(input, error, declaredNames);
  const hint = branchHint(rootSchema, error, input);
  if (keyword === "additionalProperties") return additionalPropertyIssue(context, error.params, hint, caller);
  const build = ISSUE_BUILDERS[keyword];
  const issue = build ? build(context, keyword, error.params) : defaultIssue(context, keyword);
  if (!caller && !hint.fixSuffix) return issue;
  return baseIssue(
    caller
      ? formatJsonPointer(
          keyword === "required"
            ? segmentsForPath(context.rawSegments, error.params.missingProperty)
            : context.segments,
        )
      : issue.path,
    issue.code,
    issue.message,
    hint.fixSuffix ? `${issue.fix}${hint.fixSuffix}` : issue.fix,
    issue.expected,
    issue.received,
  );
}

function schemaPathOf(error: ValidationError): string {
  return error.schemaPath;
}

function anyOfErrors(errors: readonly ValidationError[]): readonly ValidationError[] {
  return errors
    .filter((error) => text(error.keyword) === "anyOf" || text(error.keyword) === "oneOf")
    .slice()
    .sort((a, b) => schemaPathOf(b).length - schemaPathOf(a).length);
}

function branchGroups(errors: readonly ValidationError[], prefix: string): ReadonlyMap<string, ValidationError[]> {
  const groups = new Map<string, ValidationError[]>();
  for (const error of errors) {
    const branch = schemaPathOf(error).slice(prefix.length).split("/")[0] ?? "0";
    const group = groups.get(branch);
    if (group) group.push(error);
    else groups.set(branch, [error]);
  }
  return groups;
}

function uniqueRequiredScore(
  branch: JsonData | undefined,
  input: JsonData,
  instancePath: string,
  allBranchRequired: readonly ReadonlySet<string>[],
): number {
  if (!isJsonObject(branch)) return 0;
  const target = valueAt(input, pointerSegments(instancePath));
  if (!isJsonObject(target)) return 0;
  const req = branch["required"];
  if (!isJsonArray(req)) return 0;
  const presentKeys = req.filter((k): k is string => typeof k === "string" && Object.hasOwn(target, k));
  let score = 0;
  for (const key of presentKeys) {
    const othersHave = allBranchRequired.some((set) => !set.has(key));
    if (othersHave) score += 1;
  }
  return score;
}

function bestBranchErrors(
  errors: readonly ValidationError[],
  prefix: string,
  input: JsonData,
  instancePath: string,
  rootSchema?: JsonData,
): readonly ValidationError[] {
  const groups = [...branchGroups(errors, prefix).entries()];
  const branchSchemas = groups.map(([branch]) => schemaNodeAt(rootSchema, `${prefix}${branch}`));
  const valueMatched = groups.filter((_, i) => discriminantMatchesInput(branchSchemas[i], input, instancePath));
  if (valueMatched.length) {
    return valueMatched.map(([, list]) => list).sort((a, b) => a.length - b.length)[0] ?? [];
  }
  const allRequired = branchSchemas.map((s) => {
    const req = isJsonObject(s) ? s["required"] : undefined;
    return new Set(isJsonArray(req) ? req.filter((k): k is string => typeof k === "string") : []);
  });
  const scored = groups.map(([, list], i) => ({
    list,
    score: uniqueRequiredScore(branchSchemas[i], input, instancePath, allRequired),
  }));
  const maxScore = Math.max(0, ...scored.map((entry) => entry.score));
  const best = maxScore > 0 ? scored.filter((entry) => entry.score === maxScore) : scored;
  return best.map((entry) => entry.list).sort((a, b) => a.length - b.length)[0] ?? [];
}

function applyAnyOf(
  selected: readonly ValidationError[],
  anyOf: ValidationError,
  input: JsonData,
  rootSchema?: JsonData,
): readonly ValidationError[] {
  const schemaPath = schemaPathOf(anyOf);
  const prefix = `${schemaPath}/`;
  if (!schemaPath || !selected.includes(anyOf)) return selected;
  const branchErrors = selected.filter((error) => error !== anyOf && schemaPathOf(error).startsWith(prefix));
  if (!branchErrors.length) return selected;
  const best = bestBranchErrors(branchErrors, prefix, input, anyOf.instancePath, rootSchema);
  if (!best.length) return selected;
  const keep = new Set<ValidationError>([...best, anyOf]);
  const next = selected.filter((error) => !branchErrors.includes(error) || keep.has(error));
  return best.some((error) => text(error.keyword) !== "anyOf") ? next.filter((error) => error !== anyOf) : next;
}

function selectAnyOfBranches(
  errors: readonly ValidationError[],
  input: JsonData,
  rootSchema?: JsonData,
): readonly ValidationError[] {
  let selected: readonly ValidationError[] = [...errors];
  for (const anyOf of anyOfErrors(errors)) selected = applyAnyOf(selected, anyOf, input, rootSchema);
  return selected;
}

function dedupeIssues(issues: readonly ValidationIssue[]): readonly ValidationIssue[] {
  const seen = new Set<string>();
  const result: ValidationIssue[] = [];
  for (const issue of issues) {
    if (result.length >= MAX_ISSUES) break;
    const key = `${issue.path}\u0000${issue.code}\u0000${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(Object.freeze(issue));
  }
  return result;
}

function readExpectedType(raw: RawJsonInput): IssueParams["type"] {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.filter((part): part is string => typeof part === "string");
  return undefined;
}

function decodeIssueParams(raw: RawJsonInput): IssueParams {
  if (raw === null || typeof raw !== "object") return {};
  const missing = readOwnData(raw, "missingProperty");
  const additional = readOwnData(raw, "additionalProperty");
  const type = readExpectedType(readOwnData(raw, "type"));
  const limit = readOwnData(raw, "limit");
  return {
    ...(typeof missing === "string" ? { missingProperty: missing } : {}),
    ...(typeof additional === "string" ? { additionalProperty: additional } : {}),
    ...(type === undefined ? {} : { type }),
    ...(typeof limit === "number" ? { limit } : {}),
  };
}

function stringField(raw: object, key: string): string {
  const value = readOwnData(raw, key);
  return typeof value === "string" ? value : "";
}

function decodeAjvError(raw: RawJsonInput): ValidationError {
  const error = raw !== null && typeof raw === "object" ? raw : {};
  return {
    instancePath: stringField(error, "instancePath"),
    keyword: stringField(error, "keyword"),
    params: decodeIssueParams(readOwnData(error, "params")),
    schemaPath: stringField(error, "schemaPath"),
  };
}

export function validationIssuesFrom(
  rawErrors: RawJsonInput,
  input: JsonData,
  declaredNames?: ReadonlySet<string>,
  rootSchema?: JsonData,
  caller = false,
): readonly ValidationIssue[] {
  const errors = Array.isArray(rawErrors) ? rawErrors.slice(0, MAX_RAW_ERRORS).map(decodeAjvError) : [];
  const selected = selectAnyOfBranches(errors, input, rootSchema);
  const issues = dedupeIssues(
    selected.map((error) => issueForAjvError(input, error, declaredNames, rootSchema, caller)),
  );
  if (!issues.length) {
    return Object.freeze([
      baseIssue(
        caller ? "/" : "$",
        "validation",
        "input does not match the operation schema",
        "check the operation input fields and types",
      ),
    ]);
  }
  return Object.freeze(issues);
}

export function invalidJsonFailure(): Error {
  return validationFailure([
    baseIssue(
      "$",
      "json",
      "input must be plain JSON data",
      "pass a JSON object matching the operation input schema",
      "JSON data",
    ),
  ]);
}

export function inputTooLargeFailure(): Error {
  return validationFailure([
    baseIssue(
      "$",
      "size",
      "input exceeds the maximum allowed size",
      "reduce the number of fields or items in the input",
      "bounded JSON input",
    ),
  ]);
}

export function validationFailure(
  issues: readonly ValidationIssue[],
  callerIssues?: readonly ValidationIssue[],
): Error {
  const total = issues.length;
  const shown = issues.slice(0, MAX_ISSUES);
  const suffix = total > shown.length ? `; and ${String(total - shown.length)} more issue(s)` : "";
  const summaries = shown.map((issue) => issue.message).filter((message, index, all) => all.indexOf(message) === index);
  const error = new Error(`Invalid input: ${summaries.join("; ")}${suffix}`);
  Object.defineProperty(error, "issues", {
    value: Object.freeze(shown),
    enumerable: true,
    writable: false,
    configurable: false,
  });
  if (callerIssues?.length) {
    Object.defineProperty(error, CALLER_ISSUES_SYMBOL, {
      value: Object.freeze(callerIssues.slice(0, MAX_ISSUES)),
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }
  return error;
}
