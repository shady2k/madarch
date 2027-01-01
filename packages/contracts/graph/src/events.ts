import type { ExtensionDeclaration } from "@madarch/plugin-api";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

function graphEvent(
  id: keyof typeof en extends `${infer Topic}.${"title" | "description"}` ? Topic : never,
  triggerable = true,
): ExtensionDeclaration {
  const key = `${id}.description` as const;
  return Object.freeze({
    slot: "event",
    id,
    triggerable,
    description: en[key],
    locales: {
      en: { title: en[`${id}.title`], description: en[key] },
      ru: { title: ru[`${id}.title`], description: ru[key] },
    },
  });
}

export const GRAPH_EVENTS: readonly ExtensionDeclaration[] = Object.freeze([
  graphEvent("entity.created"),
  graphEvent("entity.updated"),
  graphEvent("entity.deleted"),
  graphEvent("relation.created"),
  graphEvent("relation.updated"),
  graphEvent("relation.deleted"),
  graphEvent("graph.supported"),
  graphEvent("graph.revoked"),
  graphEvent("graph.batch.committed"),
  graphEvent("fill.chunk.completed", false),
]);
