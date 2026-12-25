import { useSyncExternalStore, type ReactElement } from "react";
import {
  readerRole,
  resolveRole,
  roleExpands,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
} from "@madarch/contract-ui";

const emptyState = (): UiReaderRoleState => ({ role: null, chosen: true });

export function useReaderRole(context: UiComponentContext): UiRoleDefinition | undefined {
  const state = useSyncExternalStore(readerRole.subscribe, readerRole.read, emptyState);
  return context.roles ? resolveRole(context.roles, state.role) : undefined;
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
