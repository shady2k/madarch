import { unpackCreate } from "@madarch/entity-runtime";
import { operationActor, type OperationSpec } from "@madarch/contract-operations";
import { derivedId, pickProv, preservesDet, sameProps } from "./meta.ts";
import { upsertSchema } from "./input.operation-schemas.ts";
import { ADR_TYPE_RULE, createAdr, patchAdr, type AdrEntity } from "./spec.ts";
import { loadByIds, safeApply, settle, type EntityRuntime } from "./store.ts";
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
async function run(rt: EntityRuntime, i: Raw, ctx: Parameters<OperationSpec["handler"]>[1]) {
  const tid = await tidOf(i);
  const { scope, signal, snapshot } = await loadByIds<AdrEntity>(rt, ctx, "adr", tid ? [`node:${tid}`] : []);
  const ex = tid ? snapshot.entities.get(tid) : undefined;
  checkSlot(snapshot.nodeIds, tid, ex);
  if (preservesDet(ex, i.data)) return settle("committed", { entity: ex, unchanged: true });
  const entity = buildAdr(ex, i, tid, operationActor(ctx), rt.now());
  if (same(ex, entity, i.data)) return settle("committed", { entity: ex, unchanged: true });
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
  handler: (r, c) => run(rt, unpackCreate(r), c),
});
