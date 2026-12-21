import { useEffect, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { type readKeyEdge, type PathGroup, resolvePathGroups } from "./path-groups.ts";
import { readRows } from "./projection.ts";

const UNAVAILABLE = { groups: new Map<string, PathGroup>(), incomplete: true };

export function usePathGroups(context: UiComponentContext, key: ReturnType<typeof readKeyEdge>) {
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof resolvePathGroups>>>();
  const { side, target, relationType } = key ?? {};
  useEffect(() => {
    if (!side || !target || !relationType) return;
    const operation = `${target}.list`;
    const detail = context.operations.find(({ name }) => name === operation)?.collection?.detail;
    if (!detail || !context.operations.some(({ name }) => name === detail.operation)) {
      setGroups(UNAVAILABLE);
      return;
    }
    let active = true;
    setGroups(undefined);
    void readRows(context, operation, {}, true)
      .then((rows) => resolvePathGroups(context, { side, target, relationType }, rows, detail))
      .then((result) => {
        if (active) setGroups(result);
      })
      .catch(() => {
        if (active) setGroups(UNAVAILABLE);
      });
    return () => {
      active = false;
    };
  }, [context, side, target, relationType]);
  return key ? (groups ?? null) : undefined;
}
