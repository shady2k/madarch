import type { Logger, ServiceToken } from "@madarch/plugin-api";
import type * as O from "@madarch/contract-operations";
import type { ReceiptSink } from "@madarch/contract-operation-receipt";
import { awaitWithSignal, buildReceipt, clientOperation } from "@madarch/operation-scope";
import * as A from "./access.ts";
type Outcome = "committed" | "rolled_back" | "unknown";
type Avail = ((ws: string) => (o: string, name: string) => boolean) | undefined;
type Entry = A.GenerationState["table"] extends Map<string, infer V> ? V : never;
export const resolveSink = (
  token: ServiceToken<ReceiptSink> | undefined,
  onReceipt: ReceiptSink | undefined,
  get?: (t: ServiceToken<ReceiptSink>) => ReceiptSink | undefined,
): ReceiptSink | undefined => {
  if (token && onReceipt) throw new Error("Cannot combine receiptSinkToken with onReceipt");
  if (!token || !get) return onReceipt;
  const sink = get(token);
  if (!sink) throw new Error("Receipt sink service unavailable");
  return sink;
};
export async function recordReceipt(
  sink: ReceiptSink,
  binding: O.RuleAuthority,
  meta: readonly [string, unknown, unknown, Outcome],
  log: Logger,
): Promise<void> {
  const [op, args, res, outcome] = meta;
  const sig = AbortSignal.timeout(2_000);
  try {
    const r = await buildReceipt(binding, op, args, res, outcome);
    await awaitWithSignal(
      Promise.resolve().then(() => sink.append(r, sig)),
      sig,
    );
  } catch {
    const reason = sig.aborted ? "timeout" : "append_failed";
    log.log("operation.receipt append failed", { operation: op, outcome, reason });
  }
}
const denyClient = (h: A.Host, e: Entry, c: boolean) =>
  c && !clientOperation(e, A.readAuthorized(h, e.permission, e.scope).clientRights);
const descFor = (
  host: A.Host,
  avail: Avail,
  e: Entry,
  en: Map<string, (o: string, name: string) => boolean>,
  client = false,
) => {
  try {
    if (denyClient(host, e, client)) return [];
    const ws = A.readAuthorized(host, e.permission, e.scope).workspaceId;
    const ok = en.get(ws) ?? avail?.(ws) ?? (() => true);
    en.set(ws, ok);
    return ok(e.descriptor.owner, e.descriptor.name) ? [e.descriptor] : [];
  } catch {
    return [];
  }
};
export function discover(h: A.Host, v: Avail, st: A.GenerationState, ns: Iterable<string>, sc = false, cl = false) {
  A.assertActive(st);
  const en = new Map<string, (o: string, name: string) => boolean>();
  return [...ns].flatMap((n) => {
    const e = st.table.get(n);
    if (!e || (sc && (e.scope !== "workspace" || e.mode !== "read"))) return [];
    return descFor(h, v, e, en, cl);
  });
}
export function requireReceipt(
  ic: { scope?: unknown; state: { receiptSink?: ReceiptSink | undefined } },
  mode: string,
) {
  if (ic.scope && mode === "write" && !ic.state.receiptSink) throw new Error("Receipt sink required for scoped write");
}
