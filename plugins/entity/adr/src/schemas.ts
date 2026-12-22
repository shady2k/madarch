import type { OperationSchema } from "@madarch/contract-operations";
import { asRecord, assertAllowedKeys, checkEntityId, optInt, optString, reqString } from "./validators.ts";
export const emptySchema: OperationSchema = {
  parse: (i) => {
    if (i !== undefined) assertAllowedKeys(asRecord(i, "input"), [], "input");
    return {};
  },
};
export const idSchema: OperationSchema = {
  parse: (i) => {
    const o = asRecord(i, "input");
    assertAllowedKeys(o, ["id"], "input");
    return { id: checkEntityId(reqString(o, "id")) };
  },
};
export const searchSchema: OperationSchema = {
  parse: (i) => {
    const o = asRecord(i, "input");
    assertAllowedKeys(o, ["query", "limit"], "input");
    return { query: reqString(o, "query"), limit: optInt(o, "limit", 50, 1, 200) };
  },
};
export const createSchema: OperationSchema = {
  parse: (i) => {
    const o = asRecord(i, "input");
    const id = optString(o, "id");
    return { requestId: reqString(o, "requestId"), ...(id ? { id: checkEntityId(id) } : {}), data: o };
  },
};
export const updateSchema: OperationSchema = {
  parse: (i) => {
    const o = asRecord(i, "input");
    assertAllowedKeys(o, ["requestId", "id", "patch", "expectedVersion"], "input");
    return {
      requestId: reqString(o, "requestId"),
      id: checkEntityId(reqString(o, "id")),
      patch: asRecord(o["patch"], "patch"),
      expectedVersion:
        o["expectedVersion"] === undefined ? undefined : optInt(o, "expectedVersion", 1, 1, Number.MAX_SAFE_INTEGER),
    };
  },
};
