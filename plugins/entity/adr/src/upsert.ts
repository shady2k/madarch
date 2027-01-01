import { effectiveIdPrefix, nextIdentifier, unpackCreate, withIdentifierLock } from "@madarch/entity-runtime";
import { operationActor, type OperationSpec } from "@madarch/contract-operations";
import { derivedId, pickProv, preservesDet, sameProps } from "./meta.ts";
import { upsertSchema } from "./input.operation-schemas.ts";
import { ADR_TYPE_RULE, createAdr, patchAdr, type AdrEntity } from "./spec.ts";
import { loadByIds, loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";
type Rec = Record<string, unknown>;
type Raw = ReturnType<typeof unpackCreate>;
const body = (d: Readonly<Rec>) => Object.fromEntries(Object.entries(d).filter(([k]) => !/^(id|requestId)$/.test(k)));
const tidOf = (i: Raw) =>
  i.id ?? (typeof i.data["identifier"] === "string" ? derivedId("adr", [i.data["identifier"]]) : undefined);
const same = (ex: AdrEntity | undefined, nx: AdrEntity, d: Readonly<Rec>) =>
  !!ex && sameProps({ ...ex }, { ...nx }, [...ADR_TYPE_RULE.fields, ...Object.keys(pickProv(d))]);
const checkSlot = (nodeIds: ReadonlySet<string>, tid: string | undefined, ex: AdrEntity | undefined) => {
  if (tid && nodeIds.has(tid) && !ex) throw new Error(`Entity type conflict: ${tid}`);
};
const buildAdr = (ex: AdrEntity | undefined, i: Raw, tid: string | undefined, p: string, now: string) =>
  ex ? patchAdr(ex, body(i.data), p, now) : createAdr(i.data, tid, p, now);
const identifierText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;
async function allIdentifiers(
  rt: EntityRuntime,
  ctx: Parameters<OperationSpec["handler"]>[1],
): Promise<(string | undefined)[]> {
  const { snapshot } = await loadSnapshot<AdrEntity>(rt, ctx, "adr", true);
  return [...snapshot.entities.values()].map((a) => a.identifier);
}
async function prepareData(
  rt: EntityRuntime,
  ctx: Parameters<OperationSpec["handler"]>[1],
  i: Raw,
  originalTid: string | undefined,
  ex: AdrEntity | undefined,
): Promise<{ data: Raw["data"]; tid: string | undefined }> {
  const given = identifierText(i.data["identifier"]);
  if (given !== undefined) return { data: i.data, tid: originalTid };
  const prefix =
    effectiveIdPrefix(ADR_TYPE_RULE.createIdPrefix, "adr", ctx, rt.idPrefixes) ?? ADR_TYPE_RULE.createIdPrefix;
  const identifier = identifierText(ex?.identifier) ?? nextIdentifier(prefix, await allIdentifiers(rt, ctx));
  return { data: { ...i.data, identifier }, tid: i.id ?? (await derivedId("adr", [identifier])) };
}
async function run(rt: EntityRuntime, i: Raw, ctx: Parameters<OperationSpec["handler"]>[1]) {
  const originalTid = await tidOf(i);
  const initial = await loadByIds<AdrEntity>(rt, ctx, "adr", originalTid ? [`node:${originalTid}`] : []);
  const initialEx = originalTid ? initial.snapshot.entities.get(originalTid) : undefined;
  const prepared = await prepareData(rt, ctx, i, originalTid, initialEx);
  const current: Raw = { ...i, data: prepared.data };
  const { scope, signal, snapshot } =
    prepared.tid === originalTid
      ? initial
      : await loadByIds<AdrEntity>(rt, ctx, "adr", prepared.tid ? [`node:${prepared.tid}`] : []);
  const ex = prepared.tid ? snapshot.entities.get(prepared.tid) : undefined;
  checkSlot(snapshot.nodeIds, prepared.tid, ex);
  if (preservesDet(ex, current.data)) return settle("committed", { entity: ex, unchanged: true });
  const entity = buildAdr(ex, current, prepared.tid, operationActor(ctx), rt.now());
  if (same(ex, entity, current.data)) return settle("committed", { entity: ex, unchanged: true });
  const tx = await safeApply(rt.backend, scope, i.requestId, [{ kind: "node", value: entity }], signal);
  return settle(tx.outcome, { entity });
}
export const upsertOp = (rt: EntityRuntime): OperationSpec => ({
  name: "adr.upsert",
  description: "Upsert adr",
  locales: { en: { title: "Save ADR" }, ru: { title: "Сохранение ADR" } },
  permission: "adr.write",
  inputSchema: upsertSchema,
  mode: "write",
  handler: (r, c) => {
    const input = unpackCreate(r);
    return identifierText(input.data["identifier"]) === undefined
      ? withIdentifierLock(rt.backend, c, "adr", () => run(rt, input, c))
      : run(rt, input, c);
  },
});
