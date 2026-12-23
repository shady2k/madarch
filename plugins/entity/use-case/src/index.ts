import { defineEntity } from "@madarch/entity-runtime";
import { validateDiagramFields } from "./diagram-fields.ts";
import { schema } from "./schema.ts";

const { token: entityUseCase, create } = defineEntity({ ...schema, deletable: true });
export { entityUseCase };

type Provider = NonNullable<typeof entityUseCase.type>;

function withDiagramValidation(operation: Provider["operations"][number]): Provider["operations"][number] {
  const { name, inputSchema } = operation;
  const container = name === "use-case.update" ? "patch" : undefined;
  if (!["use-case.create", "use-case.upsert", "use-case.update"].includes(name)) return operation;
  const { parse } = inputSchema as { parse?: (this: unknown, input: unknown) => unknown };
  if (!parse) throw new Error(`Expected legacy input schema: ${name}`);
  return Object.freeze({
    ...operation,
    inputDescription:
      "Optional participants and steps are JSON arrays encoded as text. Participants have id, label and optional targetRef. Steps have id, order, from, to, label and optional targetRef and note.",
    inputSchema: {
      parse(raw: unknown) {
        const input = parse.call(inputSchema, raw);
        validateDiagramFields(input, container);
        return input;
      },
    },
  });
}

export function createEntityUseCase(options: Parameters<typeof create>[0]): ReturnType<typeof create> {
  const plugin = create(options);
  return {
    ...plugin,
    setup(ctx) {
      return plugin.setup({
        ...ctx,
        provide(token, value) {
          // The declarative entity publishes exactly one operation provider.
          const provider = value as Provider;
          const operations = Object.freeze(provider.operations.map(withDiagramValidation));
          return ctx.provide(token, Object.freeze({ ...provider, operations }) as typeof value);
        },
      });
    },
  };
}
