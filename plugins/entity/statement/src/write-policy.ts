import type { OperationSpec } from "@madarch/contract-operations";
import { entityId } from "@madarch/entity-runtime";
import {
  canRead,
  visibleTypes,
  object,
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
const isVer = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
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
export const guardStatementWrite = (op: OperationSpec) => async (a: Access, i: Data) => {
  const upd = op.name === "statement.update";
  validateFields(a, upd ? record(i["patch"]) : i, upd ? i["expectedVersion"] : undefined);
  if (!upd) await rejectLegacyName(a, string(i["name"]));
  a.signal.throwIfAborted();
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
}
export const guardStatementRelation = (op: OperationSpec) => async (a: Access, i: Data) => {
  const id = i["relationType"] === "has-statement" && typeof i["fromId"] === "string" ? i["fromId"].trim() : "";
  if (id && (await sourceNodes(a, [id])).get(id)?.entityType === "block")
    throw new Error("Block-owned has-statement relations must be written via block provider");
  await checkGrounding(a, i, op.name);
  a.signal.throwIfAborted();
  return op.handler(op.name === "statement.relation.link" ? prepLink(i, a.now) : i, { ...a.context, signal: a.signal });
};
