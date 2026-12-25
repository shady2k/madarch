import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  readerRole,
  resolveRole,
  roleExpands,
  roleSetFromPages,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
} from "@madarch/contract-ui";

const emptyState = (): UiReaderRoleState => ({ role: null, chosen: true });

export function useReaderRole(context: UiComponentContext): UiRoleDefinition | undefined {
  const roleSet = useMemo(() => roleSetFromPages(context.pages), [context.pages]);
  const state = useSyncExternalStore(readerRole.subscribe, readerRole.read, emptyState);
  return roleSet ? resolveRole(roleSet, state.role) : undefined;
}

export function wrapRoleRegion(
  context: UiComponentContext,
  role: UiRoleDefinition | undefined,
  key: string,
  label: string,
  body: ReactElement,
): ReactElement {
  const open = roleExpands(role, key);
  if (open === undefined) return body;
  const Disclosure = context.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure key={`${key}:${String(open)}`} label={label} defaultOpen={open}>
      {body}
    </Disclosure>
  );
}
