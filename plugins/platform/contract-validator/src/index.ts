import type { Plugin, ServiceCall } from "@madarch/plugin-api";
import { cappedInteger, closedEmpty, nonEmptyString, optionalId, positiveInteger } from "./generated.ts";
import { assertCallbackRecord, assertJsonData } from "./json-data.ts";
import { SCHEMAS } from "./schemas.ts";

const validators = { closedEmpty, optionalId, nonEmptyString, positiveInteger, cappedInteger };

function schemaKey(value: unknown): string {
  const schema =
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter(([key, value]) => key !== "description" || typeof value !== "string"),
        )
      : value;
  return JSON.stringify(schema, (_key, part: unknown): unknown => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(
      Object.keys(part)
        .sort()
        .map((key) => [key, Reflect.get(part, key)]),
    );
  });
}

const compiled = new Map(
  Object.entries(SCHEMAS).map(([name, schema]) => [schemaKey(schema), validators[name as keyof typeof validators]]),
);

function compile(schema: unknown): (input: unknown) => void {
  assertJsonData(schema);
  const validator = compiled.get(schemaKey(schema));
  if (!validator) throw new Error("Schema has no standalone validator; register it at build time");
  return (input) => {
    if (!validator(input)) throw new Error("Input does not match its closed schema");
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
