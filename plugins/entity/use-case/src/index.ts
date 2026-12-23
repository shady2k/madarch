import { defineEntity } from "@madarch/entity-runtime";
import { validateDiagramFields } from "./diagram-fields.ts";
import { operationSchemas } from "./update.operation-schemas.ts";
import { schema } from "./schema.ts";

const { token: entityUseCase, create } = defineEntity({ ...schema, deletable: true });
export { entityUseCase };

type Provider = NonNullable<typeof entityUseCase.type>;

const DIAGRAM_INPUT =
  "Optional participants and steps are JSON arrays encoded as text. Participants have id, label and optional targetRef. Steps have id, order, from, to, label and optional targetRef and note.";

function withDiagramValidation(operation: Provider["operations"][number]): Provider["operations"][number] {
  const { name, inputSchema } = operation;
  if (name === "use-case.update") {
    return Object.freeze({
      ...operation,
      inputDescription: DIAGRAM_INPUT,
      inputSchema: operationSchemas[0],
      validate(input: unknown) {
        validateDiagramFields(input, "patch");
        return true;
      },
    });
  }
  if (name !== "use-case.create" && name !== "use-case.upsert") return operation;
  if (!("parse" in inputSchema) || typeof inputSchema.parse !== "function")
    throw new Error(`Expected legacy input schema: ${name}`);
  const parse = (inputSchema as { parse: (raw: unknown) => unknown }).parse.bind(inputSchema);
  return Object.freeze({
    ...operation,
    inputDescription: DIAGRAM_INPUT,
    inputSchema: {
      parse(raw: unknown) {
        const input = parse(raw);
        validateDiagramFields(input, undefined);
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
