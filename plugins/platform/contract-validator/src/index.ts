import type { Plugin, ServiceCall } from "@madarch/plugin-api";
import { validators } from "../../../../vendor/contract-validator/generated.mjs";
import { assertCallbackRecord, assertJsonData, MAX_JSON_INPUT_NODES, type JsonData } from "./json-data.ts";
import { schemaKey } from "./schema-key.ts";
import {
  collectDeclaredPropertyNames,
  inputTooLargeFailure,
  invalidJsonFailure,
  validationFailure,
  validationIssuesFrom,
} from "./validation.ts";

function assertRuntimeInput(input: unknown): asserts input is JsonData {
  try {
    assertJsonData(input, "$", MAX_JSON_INPUT_NODES);
  } catch (error) {
    if (error instanceof Error && error.message.endsWith("exceeds maximum JSON node count")) {
      throw inputTooLargeFailure();
    }
    throw invalidJsonFailure();
  }
}

function compile(schema: object) {
  assertJsonData(schema);
  const validator = validators.get(schemaKey(schema));
  if (!validator)
    throw new Error("Declare the schema in *.operation-schemas.ts and run bun tools/contract-validator/build.ts");
  const declaredNames = collectDeclaredPropertyNames(schema);
  return (input: unknown) => {
    assertRuntimeInput(input);
    if (validator(input)) return;
    const rawErrors = "errors" in validator ? validator.errors : undefined;
    throw validationFailure(
      validationIssuesFrom(rawErrors, input, declaredNames, schema, false),
      validationIssuesFrom(rawErrors, input, declaredNames, schema, true),
    );
  };
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function hasCallbacks(value: object, methods: readonly string[]): boolean {
  return methods.every((method) => typeof Reflect.get(value, method) === "function");
}

// The registry validates this host-only declaration (which carries legacy parsers and handlers).
function isOperationProvider(value: object): boolean {
  return "operations" in value && Array.isArray(value.operations);
}

function isControl(kind: NonNullable<ServiceCall["controls"]>[number] | undefined, value: unknown): boolean {
  if (kind === "signal") return value instanceof AbortSignal;
  if (kind === "callback") return typeof value === "function";
  if (kind === "handle") return typeof value === "symbol";
  return isObject(value) && isObjectControl(kind, value);
}

function isObjectControl(kind: NonNullable<ServiceCall["controls"]>[number] | undefined, value: object): boolean {
  if (kind && typeof kind !== "string") return hasCallbacks(value, kind);
  return kind === "operation-provider" && isOperationProvider(value);
}

function assertArgument(kind: NonNullable<ServiceCall["controls"]>[number] | undefined, value: unknown, path: string) {
  if (kind === "client-grant") {
    if (!isObject(value)) throw new Error(`${path} must be a plain object`);
    assertCallbackRecord(value, "live", path);
  } else if (value !== undefined && !isControl(kind, value)) assertJsonData(value, path);
}

/** @public */
export function createContractValidator(options: { mode?: "strict" | "boundary" } = {}) {
  const mode = options.mode ?? "boundary";
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "contract-validator", requires: [], provides: [] },
    setup() {},
  };
  return {
    ...plugin,
    compile,
    assertInput(input: unknown) {
      if (input === undefined) return;
      assertRuntimeInput(input);
    },
    interceptServiceCall: ({ args, controls, service, method }: ServiceCall) => {
      if (mode !== "strict") return;
      for (const [index, arg] of args.entries()) {
        assertArgument(controls?.[index], arg, `${service}.${method}[${String(index)}]`);
      }
    },
  };
}
