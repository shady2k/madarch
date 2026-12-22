import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { approvedComponentIds } from "./ui-approved-plugins.ts";
import { propExpr } from "./ui-component-ids.ts";
import { isContributionForwarder } from "./ui-forwarder.ts";
import { resolveObjects, resolvePropStrings, type ResolvedObject } from "./ui-object-props.ts";
import * as R from "./ui-registration.ts";
import * as F from "./ui-registry-files.ts";
import { staticStrings } from "./ui-static-values.ts";

export { isRegistrySource } from "./ui-registry-files.ts";

type ProviderEntry = { id: string; file: string; line: number; unresolved?: boolean; reason?: string };
type RegSets = { registered: Set<ts.ObjectLiteralExpression>; spreads: Set<ts.ObjectLiteralExpression> };

export class UiKitRegistry {
  private readonly providers: ProviderEntry[] = [];
  private readonly consumers = new Map<string, Set<string>>();

  private addConsumer(id: string, file: string): void {
    const owners = this.consumers.get(id) ?? new Set<string>();
    owners.add(F.packageKey(file));
    this.consumers.set(id, owners);
  }

  private unresolved(file: string, line: number, reason: string): void {
    this.providers.push({ id: "<unresolved>", file, line, unresolved: true, reason });
  }

  private record(state: ResolvedObject, file: string, line: number, checker: ts.TypeChecker, strict: boolean): void {
    const slots = resolvePropStrings(state.slot, checker);
    if (!slots) {
      if (strict) this.unresolved(file, line, "uiPlugin module has unresolved slot");
      return;
    }
    if (!slots.includes("component")) return;
    const ids = resolvePropStrings(state.componentId, checker);
    if (!ids?.length) this.unresolved(file, line, `slot "component" has unresolved componentId`);
    else for (const id of ids) this.providers.push({ id, file, line });
  }

  private collectReg(call: ts.CallExpression, file: string, checker: ts.TypeChecker, sets: RegSets): void {
    const modArg = call.arguments[1];
    if (!modArg) return;
    const sf = call.getSourceFile();
    const res = R.resolveModules(modArg, checker);
    if (res.unresolved) {
      this.unresolved(file, lineOf(sf, call.getStart()), "uiPlugin module is not statically resolvable");
    }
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
    b: R.UiContractBindings,
    checker: ts.TypeChecker,
    skip: ReadonlySet<ts.ObjectLiteralExpression>,
  ): void {
    const states = F.mayDeclareSlot(node) ? (resolveObjects(node, checker) ?? []) : [];
    const line = lineOf(node.getSourceFile(), node.getStart());
    const kept = skip.has(node) ? [] : states.filter((s) => !isContributionForwarder(node, s, file, b, checker));
    for (const state of kept) this.record(state, file, line, checker, false);
    const isProvider = states.some((s) => {
      const slots = resolvePropStrings(s.slot, checker);
      return !!slots?.includes("component") || (!!propExpr(node, "slot") && !slots);
    });
    if (F.CONSUMER.test(file) && !isProvider) this.collectConsumers(node, file, checker);
  }

  collectSource(source: ts.SourceFile, file: string, checker: ts.TypeChecker): void {
    if (!F.isRegistrySource(file)) return;
    const b = R.collectUiContractBindings(source);
    const sets: RegSets = { registered: new Set(), spreads: new Set() };
    const passCalls = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && R.isRegistrationCall(n, file, b, checker)) this.collectReg(n, file, checker, sets);
      if (ts.isCallExpression(n)) this.collectCall(n, file, checker);
      ts.forEachChild(n, passCalls);
    };
    passCalls(source);
    const skip = new Set([...sets.registered, ...sets.spreads]);
    const passObjs = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n)) this.collectObj(n, file, b, checker, skip);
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
    const [owner] = owners;
    return (
      owners.length === 1 && !!owner && F.PROVIDER.test(owner.file) && F.packageKey(owner.file) === F.packageKey(file)
    );
  }

  private isConsumedExternally(id: string, file: string): boolean {
    const providerPkg = F.packageKey(file);
    const owners = this.consumers.get(id);
    return owners !== undefined && [...owners].some((owner) => owner !== providerPkg);
  }

  private checkApproved(entry: ProviderEntry, out: Violation[]): void {
    const pkg = F.packageKey(entry.file);
    if (entry.unresolved || !approvedComponentIds(pkg)?.has(entry.id)) {
      const msg = entry.unresolved
        ? (entry.reason ?? `slot "component" has unresolved componentId`)
        : `${entry.id} in ${pkg} is not in gates/ui-approved-plugins.ts`;
      add(out, "ui-arch/unapproved-ui-plugin", entry.file, entry.line, msg);
    }
  }

  private checkUsage(entry: ProviderEntry, seen: Map<string, string>, allowed: Set<string>, out: Violation[]): void {
    const existing = seen.get(entry.id);
    if (existing) {
      add(
        out,
        "ui-arch/ui-plugin-registry",
        entry.file,
        entry.line,
        `duplicate provider for ${entry.id} (${existing})`,
      );
    } else seen.set(entry.id, entry.file);
    if (F.PROVIDER.test(entry.file) && !allowed.has(entry.id) && !this.isConsumedExternally(entry.id, entry.file)) {
      add(out, "ui-arch/ui-plugin-registry", entry.file, entry.line, `${entry.id} has no consumer componentId`);
    }
  }

  check(out: Violation[], root = "", files: readonly string[] = []): void {
    if (root) F.checkUiPluginDirs(root, files, out);
    const allowed = F.allowedCatalog(out);
    const seen = new Map<string, string>();
    for (const entry of this.providers) {
      this.checkApproved(entry, out);
      if (!entry.unresolved) this.checkUsage(entry, seen, allowed, out);
    }
  }
}
