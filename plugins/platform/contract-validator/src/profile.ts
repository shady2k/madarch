import { assertJsonData } from "./json-data.ts";

export interface ValidationIssue {
  readonly instancePath: string;
  readonly schemaPath: string;
  readonly keyword: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly message: string;
}

interface CompiledValidator {
  (data: unknown, instancePath?: string): boolean;
  errors: readonly ValidationIssue[] | null;
}

type ValidationRun = (data: unknown, instancePath?: string) => readonly ValidationIssue[] | null;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issue(
  schemaPath: string,
  keyword: string,
  params: Readonly<Record<string, unknown>>,
  message: string,
  instancePath: string,
): ValidationIssue {
  return { instancePath, schemaPath, keyword, params, message };
}

export function failType(type: string, schemaPath: string, instancePath = ""): readonly ValidationIssue[] {
  return [issue(schemaPath, "type", { type }, `must be ${type}`, instancePath)];
}

export function failAdditional(
  additionalProperty: string,
  schemaPath: string,
  instancePath = "",
): readonly ValidationIssue[] {
  return [
    issue(
      schemaPath,
      "additionalProperties",
      { additionalProperty },
      "must NOT have additional properties",
      instancePath,
    ),
  ];
}

export function failMinLength(limit: number, schemaPath: string, instancePath = ""): readonly ValidationIssue[] {
  return [
    issue(schemaPath, "minLength", { limit }, `must NOT have fewer than ${String(limit)} characters`, instancePath),
  ];
}

export function failMaximum(limit: number, schemaPath: string, instancePath = ""): readonly ValidationIssue[] {
  return [issue(schemaPath, "maximum", { comparison: "<=", limit }, `must be <= ${String(limit)}`, instancePath)];
}

export function failMinimum(limit: number, schemaPath: string, instancePath = ""): readonly ValidationIssue[] {
  return [issue(schemaPath, "minimum", { comparison: ">=", limit }, `must be >= ${String(limit)}`, instancePath)];
}

function validateInput(run: ValidationRun, data: unknown, instancePath: string): readonly ValidationIssue[] | null {
  try {
    assertJsonData(data);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "must be JSON data";
    return [issue("#/data", "jsonData", {}, message, instancePath)];
  }
  return run(data, instancePath);
}

export function makeCompiled(run: ValidationRun): CompiledValidator {
  const compiled: CompiledValidator = Object.assign(
    (data: unknown, instancePath = ""): boolean => {
      const errors = validateInput(run, data, instancePath);
      compiled.errors = errors;
      return errors === null;
    },
    { errors: null as readonly ValidationIssue[] | null },
  );
  return compiled;
}
