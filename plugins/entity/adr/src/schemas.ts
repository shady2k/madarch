import { RELATION_TYPES, type RelationType } from "./store.ts";
import type { OperationSchema } from "@madarch/contract-operations";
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
    assertAllowedKeys(o, ["requestId", "id", "patch"], "input");
    return {
      requestId: reqString(o, "requestId"),
      id: checkEntityId(reqString(o, "id")),
      patch: asRecord(o["patch"], "patch"),
    };
  },
};
export const listRelationsSchema: OperationSchema = {
  parse(input: unknown): RelationListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(obj, ["entityId", "relationType", "direction", "includeInactive"], "input");
    const [entityId, relationType] = [optString(obj, "entityId"), optEnum(obj, "relationType", RELATION_TYPES)];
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
    const pk = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"];
    assertAllowedKeys(obj, ["requestId", "relationType", "fromId", "toId", "note", ...pk], "input");
    const [note, prov] = [
      optString(obj, "note", true),
      Object.fromEntries(pk.flatMap((k) => (obj[k] === undefined ? [] : [[k, obj[k]]]))),
    ];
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
  parse: (i): UnlinkInput => {
    const o = asRecord(i, "input");
    assertAllowedKeys(o, ["requestId", "relationType", "fromId", "toId"], "input");
    return {
      requestId: reqString(o, "requestId"),
      relationType: reqEnum(o, "relationType", RELATION_TYPES),
      fromId: checkEntityId(reqString(o, "fromId")),
      toId: checkEntityId(reqString(o, "toId")),
    };
  },
};
