import type { OperationSpec } from "@madarch/contract-operations";
import { entityId } from "@madarch/entity-runtime";
import { object, record, snapshot, string, type Access, type Data } from "./sources.ts";
async function rejectLegacyName(a: Access, name: string) {
  const canonicalId = await entityId("statement", [name, null]);
  const { nodes } = await snapshot(a, { nodeType: "statement", nodeFields: [{ field: "name", value: name }] });
  if ([...nodes.values()].some((n) => n["name"] === name && n.id !== canonicalId))
    throw new Error("Statement name requires legacy reconciliation before writing");
}
function validateFields(a: Access, fields: Data) {
  if (Object.hasOwn(fields, "language")) Intl.getCanonicalLocales(string(fields["language"]));
  if (Object.hasOwn(fields, "evidence")) throw new Error("Use grounded-in relations for evidence");
  const delegated = a.context.runPrincipal || fields["authorKind"] === "agent" || fields["fillMode"] === "agent";
  if (delegated && fields["acceptance"] !== "proposed") throw new Error("Agent changes must be proposed");
}
function validateVersion(fields: Data, version: unknown) {
  if (fields["acceptance"] === undefined || fields["acceptance"] === "proposed") return;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1)
    throw new Error("Review requires an authorized participant and the exact statement version");
}
export const guardStatementWrite = (op: OperationSpec) => async (a: Access, input: Data) => {
  const update = op.name === "statement.update";
  const fields = update ? record(input["patch"]) : input;
  validateFields(a, fields);
  validateVersion(fields, update ? input["expectedVersion"] : undefined);
  if (!update) await rejectLegacyName(a, string(input["name"]));
  a.signal.throwIfAborted();
  return op.handler(input, { ...a.context, signal: a.signal });
};
export function prepareLink(i: Data, now: () => string) {
  const evidence = i["evidence"];
  if (i["relationType"] === "grounded-in" && evidence === undefined) throw new Error("Evidence required");
  return object(evidence) ? { ...i, evidence: { verifiedAt: now(), ...evidence } } : i;
}
