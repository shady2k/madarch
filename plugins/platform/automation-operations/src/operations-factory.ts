import type * as O from "@madarch/contract-operations";
import { emptySchema } from "./automation.operation-schemas.ts";
import { parseEmpty } from "./rule-input.ts";

type AutomationOperation<Out extends object> = Omit<O.OperationSpec, "handler"> & {
  readonly handler: (input: Parameters<O.OperationSpec["handler"]>[0], context: O.OperationContext) => Promise<Out>;
};

export const binding = { owner: "automation-operations", prefix: "automation" };
export function operation<In, Out extends object>(
  name: string,
  description: string,
  locales: O.OperationLocales,
  mode: "read" | "write",
  inputSchema: O.OperationSpec["inputSchema"],
  parse: O.OperationImplementation<In, Out>["parseInput"],
  handler: (value: In, context: O.OperationContext) => Promise<Out>,
  options?: Pick<O.OperationSpec, "optionalInput" | "validate" | "eventPurpose">,
): AutomationOperation<Out> {
  return {
    name,
    description,
    locales,
    mode,
    permission: `automation.${mode}`,
    inputSchema,
    ...options,
    handler: (input, context) => {
      if (mode === "write" && context.runPrincipal) throw new Error("Automation management requires direct access");
      return handler(parse(input), context);
    },
  };
}
export const AUTO_LOC = {
  ruleList: { en: { title: "List automation rules" }, ru: { title: "Список правил автоматизации" } },
  ruleGet: { en: { title: "Read automation rule" }, ru: { title: "Чтение правила автоматизации" } },
  runList: { en: { title: "List automation runs" }, ru: { title: "Список запусков автоматизации" } },
  runGet: { en: { title: "Read automation run" }, ru: { title: "Чтение запуска автоматизации" } },
  runStart: { en: { title: "Start automation run" }, ru: { title: "Запуск автоматизации" } },
  runCancel: { en: { title: "Cancel automation run" }, ru: { title: "Отмена запуска автоматизации" } },
  schedulePreview: { en: { title: "Preview schedule runs" }, ru: { title: "Предпросмотр запусков по расписанию" } },
};
export function listOp<Item extends object>(
  name: string,
  description: string,
  locales: O.OperationLocales,
  run: (ctx: O.OperationContext) => Promise<{ items: readonly Item[] }>,
): AutomationOperation<{ items: readonly Item[] }> {
  return operation(name, description, locales, "read", emptySchema, parseEmpty, (_, ctx) => run(ctx), {
    optionalInput: true,
  });
}
