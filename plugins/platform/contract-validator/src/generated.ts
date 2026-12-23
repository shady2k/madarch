import ucs2length from "ajv/dist/runtime/ucs2length";
import {
  failAdditional,
  failMaximum,
  failMinimum,
  failMinLength,
  failType,
  isRecord,
  makeCompiled,
  type ValidationIssue,
} from "./profile.ts";

export const closedEmpty = makeCompiled(runClosedEmpty);
function runClosedEmpty(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {
  if (!isRecord(data)) {
    return failType("object", "#/type", instancePath);
  }
  for (const key0 of Object.keys(data)) {
    return failAdditional(key0, "#/additionalProperties", instancePath);
  }
  return null;
}
export const optionalId = makeCompiled(runOptionalId);
function runOptionalId(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {
  if (!isRecord(data)) {
    return failType("object", "#/type", instancePath);
  }
  for (const key0 of Object.keys(data)) {
    if (key0 !== "id") {
      return failAdditional(key0, "#/additionalProperties", instancePath);
    }
  }
  if (data.id !== undefined && Object.hasOwn(data, "id")) {
    if (typeof data.id !== "string") {
      return failType("string", "#/properties/id/type", instancePath + "/id");
    }
  }
  return null;
}
export const nonEmptyString = makeCompiled(runNonEmptyString);
function runNonEmptyString(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {
  if (typeof data !== "string") {
    return failType("string", "#/type", instancePath);
  }
  if (ucs2length(data) < 1) {
    return failMinLength(1, "#/minLength", instancePath);
  }
  return null;
}
export const positiveInteger = makeCompiled(runPositiveInteger);
function runPositiveInteger(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {
  if (typeof data !== "number" || !Number.isInteger(data) || !Number.isFinite(data)) {
    return failType("integer", "#/type", instancePath);
  }
  if (data < 1 || Number.isNaN(data)) {
    return failMinimum(1, "#/minimum", instancePath);
  }
  return null;
}
export const cappedInteger = makeCompiled(runCappedInteger);
function runCappedInteger(data: unknown, instancePath = ""): readonly ValidationIssue[] | null {
  if (typeof data !== "number" || !Number.isInteger(data) || !Number.isFinite(data)) {
    return failType("integer", "#/type", instancePath);
  }
  if (data > 100 || Number.isNaN(data)) {
    return failMaximum(100, "#/maximum", instancePath);
  }
  return null;
}
