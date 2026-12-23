import type { Plugin, ServiceCall } from "@madarch/plugin-api";
import { cappedInteger, closedEmpty, nonEmptyString, optionalId, positiveInteger } from "./generated.ts";
import { assertJsonData } from "./json-data.ts";
import { SCHEMAS } from "./schemas.ts";

const validators = { closedEmpty, optionalId, nonEmptyString, positiveInteger, cappedInteger };

function schemaKey(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown): unknown => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(
      Object.keys(part)
        .sort()
        .map((key) => [key, Reflect.get(part, key)]),
    );
  });
}

const compiled = new Map(
  Object.entries(SCHEMAS).map(([name, schema]) => {
    const validation = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "description"));
    return [schemaKey(validation), validators[name as keyof typeof validators]] as const;
  }),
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
        if (arg === undefined || isControl(controls?.[index], arg)) continue;
        assertJsonData(arg, `${service}.${method}[${String(index)}]`);
      }
    },
  };
}
