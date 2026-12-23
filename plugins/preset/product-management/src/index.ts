import { t } from "./messages.ts";
import { graph, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { PRODUCT_MANAGEMENT_PRESET, productManagement } from "./preset.ts";
import { applyOp, configureOp, stateOp, type TemplateRuntime } from "./state.ts";
import { emptySchema } from "./template.operation-schemas.ts";

export { PRODUCT_MANAGEMENT_PRESET, productManagement };

interface ProductManagementOptions {
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly maxPages?: number;
  readonly pageSize?: number;
  readonly now?: () => string;
}

const describeOp: OperationSpec = {
  name: "template.describe",
  description: t("return-the-declarative-product-management-template-definition"),
  locales: { en: { title: "Describe template" }, ru: { title: "Описание шаблона" } },
  permission: "template.read",
  inputSchema: emptySchema,
  mode: "read",
  handler: () => Promise.resolve(PRODUCT_MANAGEMENT_PRESET),
};

export function createProductManagement(options: ProductManagementOptions): Plugin {
  const { resolveScope, maxPages = 200, pageSize = 200, now = () => new Date().toISOString() } = options;
  if (!Number.isInteger(maxPages) || maxPages <= 0) throw new Error("Invalid maxPages");
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("Invalid pageSize");
  return {
    manifest: { version: "0.1.0", id: "product-management", requires: [graph], provides: [productManagement] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const controller = new AbortController();
      ctx.effect(() => () => {
        controller.abort(new Error("Product management preset stopped"));
      });
      const rt: TemplateRuntime = { backend, resolveScope, lifecycle: controller.signal, maxPages, pageSize, now };
      ctx.provide(
        productManagement,
        Object.freeze({
          owner: "product-management",
          prefix: "template",
          operations: Object.freeze(
            [describeOp, stateOp(rt), applyOp(rt), configureOp(rt)].map((op) => Object.freeze(op)),
          ),
        }),
      );
    },
  };
}
