import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { approvedComponentIds } from "./ui-approved-plugins.ts";
import { propExpr } from "./ui-component-ids.ts";
import { isContributionForwarder } from "./ui-forwarder.ts";
import { areExclusive, createForkAlloc, type BranchPath, type SafeArgCheck } from "./ui-immutability.ts";
import { resolveObjects, type ResolvedObject } from "./ui-object-props.ts";
import * as R from "./ui-registration.ts";
import * as F from "./ui-registry-files.ts";
import { staticStrings } from "./ui-static-values.ts";

export { isRegistrySource } from "./ui-registry-files.ts";

type ProviderEntry = {
  id: string;
  file: string;
  line: number;
  path: BranchPath;
  unresolved?: boolean;
  reason?: string;
};
type RegSets = { registered: Set<ts.ObjectLiteralExpression>; spreads: Set<ts.ObjectLiteralExpression> };

function allExclusive(entries: readonly ProviderEntry[]): boolean {
  return entries.every((a, i) => entries.slice(i + 1).every((b) => areExclusive(a.path, b.path)));
}

export class UiKitRegistry {
  private readonly providers: ProviderEntry[] = [];
  private readonly consumers = new Map<string, Set<string>>();
  private readonly nextFork = createForkAlloc();

  private addConsumer(id: string, file: string): void {
    (this.consumers.get(id) ?? this.consumers.set(id, new Set()).get(id))?.add(F.packageKey(file));
  }

  private unresolved(file: string, line: number, reason: string, path: BranchPath = []): void {
    this.providers.push({ id: "<unresolved>", file, line, path, unresolved: true, reason });
  }

  private checkRendererPage(slots: readonly string[], file: string, line: number, path: BranchPath): void {
    if (slots.includes("page") && file.startsWith("plugins/renderer/")) {
      this.unresolved(file, line, `renderer plugin must not register slot "page"`, path);
    }
  }

  private record(state: ResolvedObject, file: string, line: number, checker: ts.TypeChecker, strict: boolean): void {
    const slots = R.resolvePropStrings(state.slot, checker);
    if (!slots) {
      if (strict) this.unresolved(file, line, "uiPlugin module has unresolved slot", state.path);
      return;
    }
    this.checkRendererPage(slots, file, line, state.path);
    if (!slots.includes("component")) return;
    const ids = R.resolvePropStrings(state.componentId, checker);
    if (!ids?.length) this.unresolved(file, line, `slot "component" has unresolved componentId`, state.path);
    else for (const id of new Set(ids)) this.providers.push({ id, file, line, path: state.path });
  }

  private collectReg(
    call: ts.CallExpression,
    file: string,
    checker: ts.TypeChecker,
    sets: RegSets,
    safe: SafeArgCheck,
  ): void {
    const modArg = call.arguments[1];
    if (!modArg) return;
    const sf = call.getSourceFile();
    const res = R.resolveModules(modArg, checker, this.nextFork, safe);
    if (res.unresolved)
      this.unresolved(file, lineOf(sf, call.getStart()), "uiPlugin module is not statically resolvable");
    for (const state of res.objects) {
      state.literals.forEach((lit) => sets.registered.add(lit));
      state.spreadSources.forEach((lit) => sets.spreads.add(lit));
      this.record(state, file, lineOf(sf, state.literals[0]?.getStart() ?? call.getStart()), checker, true);
    }
  }

  private collectConsumers(node: ts.ObjectLiteralExpression, file: string, checker: ts.TypeChecker): void {
    for (const k of ["componentId", "rootComponentId"]) {
      for (const id of staticStrings(propExpr(node, k), checker)) this.addConsumer(id, file);
    }
  }

  private collectObj(
    node: ts.ObjectLiteralExpression,
    file: string,
    syms: R.UiContractSymbols,
    checker: ts.TypeChecker,
    skip: ReadonlySet<ts.ObjectLiteralExpression>,
    safe: SafeArgCheck,
  ): void {
    const states = F.mayDeclareSlot(node) ? (resolveObjects(node, checker, this.nextFork, safe) ?? []) : [];
    const line = lineOf(node.getSourceFile(), node.getStart());
    const kept = skip.has(node) ? [] : states.filter((s) => !isContributionForwarder(node, s, file, syms, checker));
    for (const state of kept) this.record(state, file, line, checker, false);
    const hasSlot = !!propExpr(node, "slot") || states.some((s) => s.slot.kind === "exprs");
    if (F.CONSUMER.test(file) && !hasSlot) this.collectConsumers(node, file, checker);
  }

  collectSource(source: ts.SourceFile, file: string, checker: ts.TypeChecker, syms: R.UiContractSymbols): void {
    if (!F.isRegistrySource(file)) return;
    const safe: SafeArgCheck = (call, arg) =>
      call.arguments[1] === arg && R.isRegistrationCall(call, file, syms, checker);
    const sets: RegSets = { registered: new Set(), spreads: new Set() };
    const passCalls = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && R.isRegistrationCall(n, file, syms, checker))
        this.collectReg(n, file, checker, sets, safe);
      if (ts.isCallExpression(n)) this.collectCall(n, file, checker);
      ts.forEachChild(n, passCalls);
    };
    passCalls(source);
    const skip = new Set([...sets.registered, ...sets.spreads]);
    const passObjs = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n)) this.collectObj(n, file, syms, checker, skip, safe);
      ts.forEachChild(n, passObjs);
    };
    passObjs(source);
  }

  collectCall(node: ts.CallExpression, file: string, checker: ts.TypeChecker): void {
    if (!(F.PROVIDER.test(file) || F.CONSUMER.test(file)) || node.arguments.length === 0) return;
    if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "component") return;
    for (const id of staticStrings(node.arguments[0], checker)) this.addConsumer(id, file);
  }

  owns(file: string, id: string): boolean {
    const owners = this.providers.filter((entry) => entry.id === id);
    const [first] = owners;
    if (!first || !F.PROVIDER.test(first.file)) return false;
    const pkg = F.packageKey(first.file);
    return pkg === F.packageKey(file) && owners.every((e) => F.packageKey(e.file) === pkg) && allExclusive(owners);
  }

  private isConsumedExternally(id: string, file: string): boolean {
    const providerPkg = F.packageKey(file);
    return [...(this.consumers.get(id) ?? [])].some((owner) => owner !== providerPkg);
  }

  private checkApproved(entry: ProviderEntry, out: Violation[]): void {
    const pkg = F.packageKey(entry.file);
    if (!entry.unresolved && approvedComponentIds(pkg)?.has(entry.id)) return;
    const msg = entry.unresolved
      ? (entry.reason ?? `slot "component" has unresolved componentId`)
      : `${entry.id} in ${pkg} is not in gates/ui-approved-plugins.ts`;
    add(out, "ui-arch/unapproved-ui-plugin", entry.file, entry.line, msg);
  }

  private checkUsage(
    entry: ProviderEntry,
    seen: Map<string, ProviderEntry[]>,
    allowed: Set<string>,
    out: Violation[],
  ): void {
    const prior = seen.get(entry.id) ?? [];
    const conflict = prior.find((other) => !areExclusive(other.path, entry.path));
    if (conflict)
      add(
        out,
        "ui-arch/ui-plugin-registry",
        entry.file,
        entry.line,
        `duplicate provider for ${entry.id} (${conflict.file})`,
      );
    seen.set(entry.id, [...prior, entry]);
    if (F.PROVIDER.test(entry.file) && !allowed.has(entry.id) && !this.isConsumedExternally(entry.id, entry.file))
      add(out, "ui-arch/ui-plugin-registry", entry.file, entry.line, `${entry.id} has no consumer componentId`);
  }

  check(out: Violation[], root = "", files: readonly string[] = []): void {
    if (root) F.checkUiPluginDirs(root, files, out);
    const allowed = F.allowedCatalog(out);
    const seen = new Map<string, ProviderEntry[]>();
    for (const entry of this.providers) {
      this.checkApproved(entry, out);
      if (!entry.unresolved) this.checkUsage(entry, seen, allowed, out);
    }
  }
}
