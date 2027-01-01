import { defineEntity, type EntityOperationSpec } from "@madarch/entity-runtime";
import { validateDiagramFields } from "./diagram-fields.ts";
import { schema } from "./schema.ts";
export { schema as useCaseSchema, useCaseParticipantTargets, useCasePrimaryActor } from "./schema.ts";

const { token: entityUseCase, create } = defineEntity({
  ...schema,
  labelListFields: ["participants"],
  deletable: true,
  batching: false,
});
export { entityUseCase };

const DIAGRAM_INPUT =
  "Participants and optional steps are JSON arrays encoded as text. The first participant is the primary actor. Participants have id, label and required targetRef (referencing an existing role, persona, or software-system). Steps have id, order and label, with optional targetRef and note. Provide both from and to only for steps shown in the sequence diagram.";

function withDiagramValidation(operation: EntityOperationSpec): EntityOperationSpec {
  const { recordAction } = operation;
  if (recordAction !== "update" && recordAction !== "create" && recordAction !== "upsert") return operation;
  const patchField = recordAction === "update" ? "patch" : undefined;
  return Object.freeze<EntityOperationSpec>({
    ...operation,
    inputDescription: DIAGRAM_INPUT,
    handler(input, context) {
      validateDiagramFields(input, patchField);
      return operation.handler(input, context);
    },
    validate(input) {
      validateDiagramFields(input, patchField);
      return true;
    },
  });
}

export function createEntityUseCase(options: Parameters<typeof create>[0]): ReturnType<typeof create> {
  return create(options, (_ctx, operations) => operations.map(withDiagramValidation));
}
