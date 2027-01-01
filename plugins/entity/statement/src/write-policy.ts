import { PublicOperationError, type OperationSpec } from "@madarch/contract-operations";
import { entityId } from "@madarch/entity-runtime";
import { GROUNDED_IN_TARGETS, schema } from "./schema.ts";
import {
  canRead,
  visibleTypes,
  object,
  readStatementFragmentRefs,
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
    throw new PublicOperationError("statement_legacy_name");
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
function readExpectedVersion(input: Data): number | undefined {
  const version = input["expectedVersion"];
  return typeof version === "number" && Number.isSafeInteger(version) && version >= 1 ? version : undefined;
}

function assertReviewAllowed(a: Access, fields: Data, version: number | undefined) {
  const acceptance = fields["acceptance"];
  if (acceptance === undefined || acceptance === "proposed") return;
  if (a.context.runPrincipal || isDelegatedOrAutomation(a)) {
    throw new PublicOperationError("statement_review_session_required");
  }
  if (version === undefined) throw new PublicOperationError("statement_review_version_required");
}

function validateFields(a: Access, f: Data, version: number | undefined) {
  if (Object.hasOwn(f, "language")) {
    try {
      Intl.getCanonicalLocales(string(f["language"]));
    } catch {
      throw new PublicOperationError("statement_language_invalid");
    }
  }
  if (Object.hasOwn(f, "evidence")) throw new PublicOperationError("statement_evidence_relation_required");
  if (isAgent(a, f) && f["acceptance"] !== "proposed") throw new PublicOperationError("agent_changes_must_be_proposed");
  assertReviewAllowed(a, f, version);
}
const fieldRuleValid = (
  rule: { type: string; nullable?: boolean; values?: readonly string[] },
  patch: Data,
  key: string,
): boolean => {
  const v = patch[key];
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
  for (const key of Object.keys(patch)) {
    const rule = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!rule || !fieldRuleValid(rule, patch, key)) throw new PublicOperationError("statement_patch_invalid");
    if (schema.key.includes(key as (typeof schema.key)[number]))
      throw new PublicOperationError("statement_key_immutable");
  }
  return patch;
}
function parseExpectedApproval(r: Data) {
  const version = r["statementVersion"];
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new PublicOperationError("statement_approval_invalid");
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
  const expected = readExpectedVersion(i);
  if (expected === undefined) throw new PublicOperationError("statement_approval_invalid");
  const expectedApproval = parseExpectedApproval(record(i["expectedApproval"]));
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
  const refs = readStatementFragmentRefs(fields);
  if (!refs) throw new PublicOperationError("statement_fragment_refs_invalid");
  if (!refs.length) return;
  const targetIds = [...new Set(refs.map((r) => r.targetId))];
  const targets = await sourceNodes(a, targetIds);
  const allowed = visibleTypes(a, [...targets.values()]);
  for (const id of targetIds) {
    const target = targets.get(id);
    if (!target || !canRead(allowed, target)) throw new PublicOperationError("statement_reference_unavailable");
  }
}

export const guardStatementWrite = (op: OperationSpec, upd: boolean) => async (a: Access, i: Data) => {
  const fields = upd ? record(i["patch"]) : i;
  validateFields(a, fields, upd ? readExpectedVersion(i) : undefined);
  await checkFragmentRefsAccess(a, fields);
  if (!upd) await rejectLegacyName(a, string(i["name"]));
  a.signal.throwIfAborted();
  if (upd && i["expectedApproval"] !== undefined) return updateWithExpectedApproval(a, i);
  return op.handler(i, { ...a.context, signal: a.signal });
};
function prepLink(i: Data, now: () => string) {
  if (i["relationType"] === "grounded-in" && i["evidence"] === undefined)
    throw new PublicOperationError("statement_evidence_required");
  return object(i["evidence"]) ? { ...i, evidence: { verifiedAt: now(), ...i["evidence"] } } : i;
}
type RelationAction = "relation.link" | "relation.unlink";
const ALLOWED_GROUNDED_IN_TARGETS: ReadonlySet<string> = new Set(GROUNDED_IN_TARGETS);
function assertGroundedInTargetType(type: string) {
  if (type === "account" || type === "person")
    throw new PublicOperationError("statement_evidence_target_person_or_account");
  if (!ALLOWED_GROUNDED_IN_TARGETS.has(type)) throw new PublicOperationError("statement_evidence_target_invalid");
}
async function checkGrounding(a: Access, i: Data, action: RelationAction) {
  if (i["relationType"] !== "grounded-in") return;
  const agent = isAgent(a, i);
  if (action !== "relation.link") {
    if (agent) throw new PublicOperationError("statement_evidence_retraction_denied");
    return;
  }
  const sourceId = agent ? string(i["toId"]) : typeof i["toId"] === "string" ? i["toId"].trim() : "";
  if (!sourceId) return;
  const source = (await sourceNodes(a, [sourceId])).get(sourceId);
  if (agent && (!source || !canRead(visibleTypes(a, [source]), source)))
    throw new PublicOperationError("statement_evidence_source_unavailable");
  if (source) assertGroundedInTargetType(source.entityType);
  if (agent && source?.entityType === "quote" && i["evidence"] !== "quote")
    throw new PublicOperationError("statement_evidence_required");
}
export const guardStatementRelation = (op: OperationSpec, action: RelationAction) => async (a: Access, i: Data) => {
  const id = i["relationType"] === "has-statement" && typeof i["fromId"] === "string" ? i["fromId"].trim() : "";
  if (id && (await sourceNodes(a, [id])).get(id)?.entityType === "block")
    throw new PublicOperationError("block_statement_relation_requires_provider");
  await checkGrounding(a, i, action);
  a.signal.throwIfAborted();
  return op.handler(action === "relation.link" ? prepLink(i, a.now) : i, { ...a.context, signal: a.signal });
};
