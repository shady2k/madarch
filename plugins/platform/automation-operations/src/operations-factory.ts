import * as O from "@madarch/contract-operations";
import { emptySchema } from "./automation.operation-schemas.ts";
import { parseEmpty } from "./rule-input.ts";

export const binding = { owner: "automation-operations", prefix: "automation" };
export function operation<T>(
  name: string,
  description: string,
  locales: O.OperationLocales,
  mode: "read" | "write",
  inputSchema: O.OperationSpec["inputSchema"],
  parse: (input: unknown) => T,
  handler: (value: T, context: O.OperationContext) => Promise<unknown>,
  options?: Pick<O.OperationSpec, "optionalInput" | "validate">,
): O.OperationSpec {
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
export function listOp(
  name: string,
  description: string,
  locales: O.OperationLocales,
  run: (ctx: O.OperationContext) => Promise<unknown>,
) {
  return operation(name, description, locales, "read", emptySchema, parseEmpty, (_, ctx) => run(ctx), {
    optionalInput: true,
  });
}
