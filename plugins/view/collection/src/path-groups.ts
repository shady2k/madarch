import { record, type UiComponentContext } from "@madarch/contract-ui";

export interface PathGroup {
  readonly id: string;
  readonly label: string;
}

export function readKeyEdge(value: unknown) {
  const edge = record(value);
  if (!edge) return undefined;
  const { side, target, relationType } = edge;
  if (typeof target !== "string" || typeof relationType !== "string") return undefined;
  return side === "from" || side === "to" ? { side, target, relationType } : undefined;
}

type KeyEdge = NonNullable<ReturnType<typeof readKeyEdge>>;
type Collection = NonNullable<UiComponentContext["operations"][number]["collection"]>;

async function ownerLinks(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  detail: NonNullable<Collection["detail"]>,
  group: PathGroup,
  key: KeyEdge,
) {
  const row = record(await context.invoke(detail.operation, { [detail.inputField]: group.id }, context.signal));
  const field = key.side === "from" ? (detail.incomingField ?? "incoming") : (detail.outgoingField ?? "outgoing");
  const endpoint = key.side === "from" ? "fromId" : "toId";
  const links: readonly unknown[] = Array.isArray(row?.[field]) ? row[field] : [];
  return links.flatMap((value) => {
    const edge = record(value);
    const child = edge?.[endpoint];
    return edge?.relationType === key.relationType && typeof child === "string" ? [child] : [];
  });
}

export async function resolvePathGroups(
  context: Pick<UiComponentContext, "invoke" | "signal">,
  key: KeyEdge,
  rows: Record<string, unknown>[],
  detail: NonNullable<Collection["detail"]>,
) {
  const groups = new Map<string, PathGroup>();
  let incomplete = false;
  for (const owner of rows) {
    const id = owner[detail.idField];
    if (typeof id !== "string") continue;
    const title = owner[detail.titleField ?? "title"];
    const group = { id, label: typeof title === "string" ? title : id };
    context.signal.throwIfAborted();
    const links = await ownerLinks(context, detail, group, key).catch(() => undefined);
    if (!links) incomplete = true;
    for (const child of links ?? []) groups.set(child, group);
  }
  return { groups, incomplete };
}
