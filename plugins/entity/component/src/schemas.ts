import type { OperationSchema } from "@madarch/contract-operations";
import { asRecord, assertAllowedKeys, checkEntityId, optInt, optString, reqString } from "./validators.ts";
export const emptySchema: OperationSchema = {
  parse(input: unknown) {
    if (input === undefined) return {};
    assertAllowedKeys(asRecord(input, "input"), [], "input");
    return {};
  },
};
export const idSchema: OperationSchema = {
  parse(input: unknown) {
    const obj = asRecord(input, "input");
    assertAllowedKeys(obj, ["id"], "input");
    return { id: checkEntityId(reqString(obj, "id")) };
  },
};
export const searchSchema: OperationSchema = {
  parse(input: unknown) {
    const obj = asRecord(input, "input");
    assertAllowedKeys(obj, ["query", "limit"], "input");
    return { query: reqString(obj, "query"), limit: optInt(obj, "limit", 50, 1, 200) };
  },
};
export const createSchema: OperationSchema = {
  parse(input: unknown) {
    const obj = asRecord(input, "input");
    const id = optString(obj, "id");
    return {
      requestId: reqString(obj, "requestId"),
      ...(id !== undefined ? { id: checkEntityId(id) } : {}),
      data: obj,
    };
  },
};
export const updateSchema: OperationSchema = {
  parse(input: unknown) {
    const obj = asRecord(input, "input");
    assertAllowedKeys(obj, ["requestId", "id", "patch", "expectedVersion"], "input");
    return {
      requestId: reqString(obj, "requestId"),
      id: checkEntityId(reqString(obj, "id")),
      patch: asRecord(obj["patch"], "patch"),
      expectedVersion:
        obj["expectedVersion"] === undefined
          ? undefined
          : optInt(obj, "expectedVersion", 1, 1, Number.MAX_SAFE_INTEGER),
    };
  },
};
export const keySchema: OperationSchema = {
  parse(input: unknown) {
    const obj = asRecord(input, "input");
    assertAllowedKeys(obj, ["name", "ownerId"], "input");
    return { name: reqString(obj, "name"), ownerId: checkEntityId(reqString(obj, "ownerId")) };
  },
};
