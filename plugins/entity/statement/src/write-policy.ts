import type { OperationSpec } from "@madarch/contract-operations";
import { entityId } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";
import {
  canRead,
  visibleTypes,
  object,
  parseRawFragmentRefs,
  record,
  snapshot,
  sourceNodes,
  string,
  type Access,
  type Data,
} from "./sources.ts";
async function rejectLegacyName(a: Access, name: string) {
  const id = await entityId("statement", [name, null]);
  const { nodes } = await snapshot(a, { nodeType: "statement", nodeFields: [{ field: "name", value: name }] });
  if ([...nodes.values()].some((n) => n["name"] === name && n.id !== id))
    throw new Error("Statement name requires legacy reconciliation before writing");
}
const AUTOMATION_VIAS = new Set(["cli", "mcp", "webhook"]);
const isDelegated = (audit: NonNullable<Access["context"]["audit"]>) =>
  Boolean(audit.runId || audit.issuedBy || audit.causedBy || audit.effectivePrincipal.scope.allowedOperations);
const isAutomationVia = (via: string) => AUTOMATION_VIAS.has(via) || via.startsWith("automation:");
const isDelegatedOrAutomation = (a: Access) => {
  const audit = a.context.audit;
  if (!audit) return true;
  if (isDelegated(audit) || isAutomationVia(audit.via)) return true;
  return audit.actor.kind === "agent" || audit.actor.kind === "automation" || audit.actor.kind === "system";
};
const isAgent = (a: Access, f: Data) =>
  Boolean(
    a.context.runPrincipal || isDelegatedOrAutomation(a) || f["authorKind"] === "agent" || f["fillMode"] === "agent",
  );
const isVer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
function assertReviewAllowed(a: Access, acceptance: unknown, version: unknown) {
  if (acceptance === undefined || acceptance === "proposed") return;
  if (a.context.runPrincipal || isDelegatedOrAutomation(a)) {
    throw new Error("Review requires an interactive human session");
  }
  if (!isVer(version)) throw new Error("Review requires an authorized participant and the exact statement version");
}

function validateFields(a: Access, f: Data, v: unknown) {
  if (Object.hasOwn(f, "language")) Intl.getCanonicalLocales(string(f["language"]));
  if (Object.hasOwn(f, "evidence")) throw new Error("Use grounded-in relations for evidence");
  if (isAgent(a, f) && f["acceptance"] !== "proposed") throw new Error("Agent changes must be proposed");
  assertReviewAllowed(a, f["acceptance"], v);
}
const fieldRuleValid = (
  rule: { type: string; nullable?: boolean; values?: readonly string[] },
  v: unknown,
): boolean => {
  if (v === null) return rule.nullable === true;
  if (rule.type === "text") return typeof v === "string";
  if (rule.type === "integer") return typeof v === "number" && Number.isSafeInteger(v);
  if (rule.type === "value-set-value") return typeof v === "string" && Boolean(rule.values?.includes(v));
  return false;
};
function validateStatementPatch(patch: Data): Data {
  const fields = schema.fields as Readonly<
    Record<string, { type: string; nullable?: boolean; values?: readonly string[] }>
  >;
  for (const [key, value] of Object.entries(patch)) {
    const rule = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!rule || !fieldRuleValid(rule, value)) throw new Error(`Invalid field: ${key}`);
    if (schema.key.includes(key as (typeof schema.key)[number])) throw new Error(`Immutable key: ${key}`);
  }
  return patch;
}
function parseExpectedApproval(raw: unknown) {
  const r = record(raw);
  const version = r["statementVersion"];
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new Error("Expected positive safe integer statementVersion");
  }
  const opt = (k: string) => (r[k] === undefined ? {} : { [k]: string(r[k]) });
  return {
    sourceId: string(r["sourceId"]),
    sourceLocator: string(r["sourceLocator"]),
    sourceDigest: string(r["sourceDigest"]),
    statementVersion: version,
    ...opt("entityId"),
    ...opt("fragmentField"),
    ...opt("fragmentId"),
    ...opt("fragmentDigest"),
  };
}
async function updateWithExpectedApproval(a: Access, i: Data) {
  const [id, requestId, patch] = [string(i["id"]), string(i["requestId"]), record(i["patch"])];
  const expected = i["expectedVersion"];
  if (!isVer(expected)) throw new Error("Expected positive safe integer expectedVersion");
  const expectedApproval = parseExpectedApproval(i["expectedApproval"]);
  const cur = (await sourceNodes(a, [id])).get(id);
  if (cur?.["version"] !== expected) {
    return a.graph.apply(a.scope, requestId, [], a.signal, {
      id,
      expectedVersion: expected,
      observedVersion: typeof cur?.["version"] === "number" ? cur["version"] : undefined,
      patch,
      expectedApproval,
    });
  }
  const patched = validateStatementPatch(patch);
  const next = {
    ...cur,
    ...patched,
    updatedAt: a.now(),
    updatedBy: a.context.principal.id,
    version: expected + 1,
    title: string({ ...cur, ...patched }["name"]),
  };
  return a.graph.apply(a.scope, requestId, [{ kind: "node", value: next }], a.signal, {
    id,
    expectedVersion: expected,
    observedVersion: expected,
    patch,
    expectedApproval,
  });
}
async function checkFragmentRefsAccess(a: Access, fields: Data) {
  if (!Object.hasOwn(fields, "fragmentRefs") || fields["fragmentRefs"] == null) return;
  const refs = parseRawFragmentRefs(fields["fragmentRefs"]);
  if (!refs) throw new Error("Invalid fragmentRefs");
  if (!refs.length) return;
  const targetIds = [...new Set(refs.map((r) => r.targetId))];
  const targets = await sourceNodes(a, targetIds);
  const allowed = visibleTypes(a, [...targets.values()]);
  for (const id of targetIds) {
    const target = targets.get(id);
    if (!target || !canRead(allowed, target)) throw new Error("Referenced entity unavailable");
  }
}

export const guardStatementWrite = (op: OperationSpec) => async (a: Access, i: Data) => {
  const upd = op.name === "statement.update";
  const fields = upd ? record(i["patch"]) : i;
  validateFields(a, fields, upd ? i["expectedVersion"] : undefined);
  await checkFragmentRefsAccess(a, fields);
  if (!upd) await rejectLegacyName(a, string(i["name"]));
  a.signal.throwIfAborted();
  if (upd && i["expectedApproval"] !== undefined) return updateWithExpectedApproval(a, i);
  return op.handler(i, { ...a.context, signal: a.signal });
};
function prepLink(i: Data, now: () => string) {
  if (i["relationType"] === "grounded-in" && i["evidence"] === undefined) throw new Error("Evidence required");
  return object(i["evidence"]) ? { ...i, evidence: { verifiedAt: now(), ...i["evidence"] } } : i;
}
async function checkGrounding(a: Access, i: Data, name: string) {
  if (i["relationType"] !== "grounded-in" || !isAgent(a, i)) return;
  if (name !== "statement.relation.link") throw new Error("Agent cannot retract a source link");
  const sourceId = string(i["toId"]);
  const source = (await sourceNodes(a, [sourceId])).get(sourceId);
  if (!source || !canRead(visibleTypes(a, [source]), source)) throw new Error("Evidence source unavailable");
  if (source.entityType === "quote" && i["evidence"] !== "quote")
    throw new Error("Quote grounding requires quote evidence");
}
export const guardStatementRelation = (op: OperationSpec) => async (a: Access, i: Data) => {
  const id = i["relationType"] === "has-statement" && typeof i["fromId"] === "string" ? i["fromId"].trim() : "";
  if (id && (await sourceNodes(a, [id])).get(id)?.entityType === "block")
    throw new Error("Block-owned has-statement relations must be written via block provider");
  await checkGrounding(a, i, op.name);
  a.signal.throwIfAborted();
  return op.handler(op.name === "statement.relation.link" ? prepLink(i, a.now) : i, { ...a.context, signal: a.signal });
};
