import type { OperationSchema } from "@madarch/contract-operations";
import { RELATION_TYPES, type RelationType } from "./store.ts";
import {
  asRecord,
  assertAllowedKeys,
  checkEntityId,
  optBool,
  optEnum,
  optInt,
  optString,
  reqEnum,
  reqString,
} from "./validators.ts";
const DIRECTIONS = ["out", "in", "both"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export interface RelationListInput {
  readonly entityId?: string;
  readonly relationType?: RelationType;
  readonly direction: Direction;
  readonly includeInactive: boolean;
}
export interface LinkInput {
  readonly requestId: string;
  readonly relationType: RelationType;
  readonly fromId: string;
  readonly toId: string;
  readonly note?: string;
}
export interface UnlinkInput {
  readonly requestId: string;
  readonly relationType: RelationType;
  readonly fromId: string;
  readonly toId: string;
}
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
    assertAllowedKeys(obj, ["requestId", "id", "patch"], "input");
    return {
      requestId: reqString(obj, "requestId"),
      id: checkEntityId(reqString(obj, "id")),
      patch: asRecord(obj["patch"], "patch"),
    };
  },
};
export const listRelationsSchema: OperationSchema = {
  parse(input: unknown): RelationListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(obj, ["entityId", "relationType", "direction", "includeInactive"], "input");
    const entityId = optString(obj, "entityId");
    const relationType = optEnum(obj, "relationType", [...RELATION_TYPES, "container.contains-component"] as const);
    return {
      ...(entityId !== undefined ? { entityId: checkEntityId(entityId) } : {}),
      ...(relationType !== undefined ? { relationType } : {}),
      direction: optEnum(obj, "direction", DIRECTIONS) ?? "both",
      includeInactive: optBool(obj, "includeInactive", false),
    };
  },
};
export const linkSchema: OperationSchema = {
  parse(input: unknown): LinkInput {
    const obj = asRecord(input, "input");
    const provKeys = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"];
    assertAllowedKeys(obj, ["requestId", "relationType", "fromId", "toId", "note", ...provKeys], "input");
    const note = optString(obj, "note", true);
    const prov = Object.fromEntries(provKeys.flatMap((k) => (obj[k] !== undefined ? [[k, obj[k]]] : [])));
    return {
      requestId: reqString(obj, "requestId"),
      relationType: reqEnum(obj, "relationType", RELATION_TYPES),
      fromId: checkEntityId(reqString(obj, "fromId")),
      toId: checkEntityId(reqString(obj, "toId")),
      ...(note !== undefined ? { note } : {}),
      ...prov,
    };
  },
};
export const unlinkSchema: OperationSchema = {
  parse(input: unknown): UnlinkInput {
    const obj = asRecord(input, "input");
    assertAllowedKeys(obj, ["requestId", "relationType", "fromId", "toId"], "input");
    return {
      requestId: reqString(obj, "requestId"),
      relationType: reqEnum(obj, "relationType", RELATION_TYPES),
      fromId: checkEntityId(reqString(obj, "fromId")),
      toId: checkEntityId(reqString(obj, "toId")),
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
