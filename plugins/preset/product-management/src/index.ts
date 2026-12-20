import { t } from "./messages.ts";
import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { PRODUCT_MANAGEMENT_PRESET, productManagement } from "./preset.ts";
import { applyOp, configureOp, emptySchema, stateOp, type TemplateRuntime } from "./state.ts";

export { PRODUCT_MANAGEMENT_PRESET, productManagement };

interface ProductManagementOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
}

function describeOp(): OperationSpec {
  return {
    name: "template.describe",
    description: t("return-the-declarative-product-management-template-definition"),
    permission: "template.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(PRODUCT_MANAGEMENT_PRESET),
  };
}

function buildRuntime(
  backend: Graph,
  options: ProductManagementOptions,
  lifecycle: AbortSignal,
  isStopped: () => boolean,
): TemplateRuntime {
  return {
    backend,
    resolveScope: options.resolveScope,
    lifecycle,
    assertActive: () => {
      if (isStopped()) throw new Error("Product management preset stopped");
    },
    maxPages: options.maxPages ?? 200,
    pageSize: options.pageSize ?? 200,
    now: options.now ?? (() => new Date().toISOString()),
  };
}

export function createProductManagement(options: ProductManagementOptions): Plugin {
  const maxPages = options.maxPages ?? 200;
  const pageSize = options.pageSize ?? 200;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  return {
    manifest: { id: "product-management", requires: [graph.name], provides: [productManagement.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const lifecycle = new AbortController();
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
        lifecycle.abort(new Error("Product management preset stopped"));
      });
      const rt = buildRuntime(backend, options, lifecycle.signal, () => stopped);
      ctx.provide(
        productManagement,
        Object.freeze({
          owner: "product-management",
          prefix: "template",
          operations: Object.freeze([
            Object.freeze(describeOp()),
            Object.freeze(stateOp(rt)),
            Object.freeze(applyOp(rt)),
            Object.freeze(configureOp(rt)),
          ]),
        }),
      );
    },
  };
}
