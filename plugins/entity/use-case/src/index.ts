import { defineEntity } from "@madarch/entity-runtime";
import { validateDiagramFields } from "./diagram-fields.ts";
import { schema } from "./schema.ts";

const { token: entityUseCase, create } = defineEntity({ ...schema, deletable: true, batching: false });
export { entityUseCase };

type Provider = NonNullable<typeof entityUseCase.type>;

const DIAGRAM_INPUT =
  "Participants and optional steps are JSON arrays encoded as text. The first participant is the primary actor. Participants have id, label and optional targetRef. Steps have id, order, from, to, label and optional targetRef and note.";

function withCollectionFormat(operation: Provider["operations"][number]): Provider["operations"][number] {
  if (!operation.collection) return operation;
  return Object.freeze({
    ...operation,
    collection: Object.freeze({
      ...operation.collection,
      labelListFields: ["participants"],
    }),
  });
}

function withDiagramValidation(operation: Provider["operations"][number]): Provider["operations"][number] {
  const { name } = operation;
  const update = name === "use-case.update";
  if (!update && name !== "use-case.create" && name !== "use-case.upsert") return withCollectionFormat(operation);
  return Object.freeze({
    ...operation,
    inputDescription: DIAGRAM_INPUT,
    handler(input, context) {
      validateDiagramFields(input, update ? "patch" : undefined);
      return operation.handler(input, context);
    },
    validate(input: unknown) {
      validateDiagramFields(input, update ? "patch" : undefined);
      return true;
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
