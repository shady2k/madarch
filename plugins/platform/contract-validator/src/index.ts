import type { Plugin, ServiceCall } from "@madarch/plugin-api";
import { validators } from "../../../../vendor/contract-validator/generated.mjs";
import { assertCallbackRecord, assertJsonData } from "./json-data.ts";
import { schemaKey } from "./schema-key.ts";

function compile(schema: unknown): (input: unknown) => void {
  assertJsonData(schema);
  const validator = validators.get(schemaKey(schema));
  if (!validator)
    throw new Error("Declare the schema in *.operation-schemas.ts and run bun tools/contract-validator/build.ts");
  return (input) => {
    try {
      assertJsonData(input);
      if (validator(input)) return;
    } catch {
      // Do not expose input or diagnostic paths at this boundary.
    }
    throw new Error("Invalid input");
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
    manifest: { id: "contract-validator", requires: [], provides: [], description: "Standalone contract validation" },
    setup() {},
  };
  return {
    ...plugin,
    compile,
    assertInput(input: unknown) {
      if (input !== undefined) assertJsonData(input);
    },
    interceptServiceCall: ({ args, controls, service, method }: ServiceCall) => {
      if (mode !== "strict") return;
      for (const [index, arg] of args.entries()) {
        assertArgument(controls?.[index], arg, `${service}.${method}[${String(index)}]`);
      }
    },
  };
}
