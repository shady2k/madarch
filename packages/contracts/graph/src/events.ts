import type { ExtensionDeclaration } from "@madarch/plugin-api";

const ev = (id: string, en: string, ru: string, description: string, triggerable = true): ExtensionDeclaration =>
  Object.freeze({
    slot: "event",
    id,
    description,
    triggerable,
    locales: Object.freeze({
      en: Object.freeze({ title: en, description }),
      ru: Object.freeze({ title: ru }),
    }),
  });

export const GRAPH_EVENTS: readonly ExtensionDeclaration[] = Object.freeze([
  ev("entity.created", "Created", "Создано", "A graph entity node was created"),
  ev("entity.updated", "Updated", "Изменено", "A graph entity node was updated"),
  ev("entity.deleted", "Deleted", "Удалено", "A graph entity node was retracted"),
  ev("relation.created", "Relation added", "Связь добавлена", "A graph relation edge was created"),
  ev("relation.updated", "Relation order updated", "Порядок связей изменён", "Ordered graph relations were reordered"),
  ev("relation.deleted", "Relation removed", "Связь удалена", "A graph relation edge was retracted"),
  ev("graph.supported", "Fact recorded", "Факт записан", "A supporting graph fact was recorded"),
  ev("graph.revoked", "Fact retracted", "Факт отозван", "A supporting graph fact was retracted"),
  ev("fill.chunk.completed", "Fill batch completed", "Пакет заполнения обработан", "A fill batch was committed", false),
]);
