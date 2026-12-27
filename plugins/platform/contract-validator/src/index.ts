import type { Plugin, ServiceCall } from "@madarch/plugin-api";
import { validators } from "../../../../vendor/contract-validator/generated.mjs";
import { assertCallbackRecord, assertJsonData, MAX_JSON_INPUT_NODES } from "./json-data.ts";
import { schemaKey } from "./schema-key.ts";
import {
  collectDeclaredPropertyNames,
  inputTooLargeFailure,
  invalidJsonFailure,
  validationFailure,
  validationIssuesFrom,
} from "./validation.ts";

type ValidatorWithErrors = ((input: unknown) => boolean) & { errors?: readonly unknown[] | null };

function assertRuntimeInput(input: unknown): void {
  try {
    assertJsonData(input, "$", MAX_JSON_INPUT_NODES);
  } catch (error) {
    if (error instanceof Error && error.message.endsWith("exceeds maximum JSON node count")) {
      throw inputTooLargeFailure();
    }
    throw invalidJsonFailure();
  }
}

function compile(schema: unknown): (input: unknown) => void {
  assertJsonData(schema);
  const validator = validators.get(schemaKey(schema)) as ValidatorWithErrors | undefined;
  if (!validator)
    throw new Error("Declare the schema in *.operation-schemas.ts and run bun tools/contract-validator/build.ts");
  const declaredNames = collectDeclaredPropertyNames(schema);
  return (input) => {
    assertRuntimeInput(input);
    if (validator(input)) return;
    throw validationFailure(validationIssuesFrom(validator, input, declaredNames));
  };
}

function hasCallbacks(value: unknown, methods: readonly string[]): boolean {
  if (value === null || typeof value !== "object") return false;
  return methods.every((method) => typeof Reflect.get(value, method) === "function");
}

// The registry validates this host-only declaration (which carries legacy parsers and handlers).
function isOperationProvider(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  return Array.isArray((value as { operations?: unknown }).operations);
}

function isControl(kind: NonNullable<ServiceCall["controls"]>[number] | undefined, value: unknown): boolean {
  if (kind === "signal") return value instanceof AbortSignal;
  if (kind === "callback") return typeof value === "function";
  if (kind === "handle") return typeof value === "symbol";
  if (kind && typeof kind !== "string") return hasCallbacks(value, kind);
  return kind === "operation-provider" && isOperationProvider(value);
}

function assertArgument(kind: NonNullable<ServiceCall["controls"]>[number] | undefined, value: unknown, path: string) {
  if (kind === "client-grant") assertCallbackRecord(value, "live", path);
  else if (value !== undefined && !isControl(kind, value)) assertJsonData(value, path);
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
