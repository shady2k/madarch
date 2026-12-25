import { messages } from "@madarch/contract-i18n";
import { useSyncExternalStore, type ReactElement } from "react";
import {
  installReaderRole,
  readerRole,
  readRoleSet,
  resolveRole,
  roleSetFromPages,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiReaderRoleRuntime,
  type UiReaderRoleState,
  type UiReactComponentProps,
  type UiRoleSet,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const STORAGE_KEY = "madarch.reader-role";
const listeners = new Set<() => void>();

type StoredReaderRole = { readonly readerRole?: unknown; readonly chosen?: unknown };

function readStored(): UiReaderRoleState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as StoredReaderRole | null) : null;
    return {
      role: typeof parsed?.readerRole === "string" ? parsed.readerRole : null,
      chosen: parsed?.chosen === true,
    };
  } catch {
    return { role: null, chosen: false };
  }
}

function writeStored(state: UiReaderRoleState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ readerRole: state.role, chosen: state.chosen }));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

let state = readStored();
function publish(next: UiReaderRoleState): void {
  state = next;
  writeStored(next);
  for (const listener of listeners) listener();
}

const runtime: UiReaderRoleRuntime = {
  read: () => state,
  set: (role) => {
    publish({ role, chosen: true });
  },
  skip: (defaultRole) => {
    publish({ role: defaultRole, chosen: true });
  },
  subscribe: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  sync: () => {
    state = readStored();
    for (const listener of listeners) listener();
  },
};
installReaderRole(runtime);

const defaultState = (): UiReaderRoleState => ({ role: null, chosen: false });

function roleLabel(roleSet: UiRoleSet, key: string): string {
  const translate = messages(roleSet.presentation.namespace, roleSet.presentation.locales);
  return translate(key);
}

function HeaderSwitcher({
  context,
  roleSet,
  state: current,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly roleSet: UiRoleSet;
  readonly state: UiReaderRoleState;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const active = resolveRole(roleSet, current.role);
  return (
    <ChoiceMenu
      className="shell-role-slot !h-7 !w-7 !p-0 justify-center"
      compactIcon="user-round"
      testId="role-switcher"
      label={t("reading-role")}
      value={active.id}
      options={roleSet.roles.map((role) => ({ value: role.id, label: roleLabel(roleSet, role.labelKey) }))}
      onChange={readerRole.set}
    />
  );
}

function RoleButtons({
  context,
  roleSet,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly roleSet: UiRoleSet;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const translate = messages(roleSet.presentation.namespace, roleSet.presentation.locales);
  return (
    <>
      {roleSet.roles.map((role) => (
        <Button
          key={role.id}
          variant={role.id === roleSet.defaultRole ? "outline" : "ghost"}
          size="sm"
          data-testid={`role-choice-${role.id}`}
          {...(role.descriptionKey ? { title: translate(role.descriptionKey) } : {})}
          onClick={() => {
            readerRole.set(role.id);
          }}
        >
          {translate(role.labelKey)}
        </Button>
      ))}
      <Button
        variant="ghost"
        size="sm"
        data-testid="role-skip"
        onClick={() => {
          readerRole.skip(roleSet.defaultRole);
        }}
      >
        {t("skip")}
      </Button>
    </>
  );
}

function FirstVisit({
  context,
  roleSet,
  state: current,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly roleSet: UiRoleSet;
  readonly state: UiReaderRoleState;
}): ReactElement | null {
  if (current.chosen) return null;
  const Card = context.component("ui.card");
  const choices = (
    <div className="flex flex-wrap items-center gap-2">
      <RoleButtons context={context} roleSet={roleSet} />
    </div>
  );
  return (
    <div className="home-role-prompt" data-testid="role-first-visit">
      <Card variant="soft" title={t("choose-role")} description={t("first-visit-description")} content={choices} />
    </div>
  );
}

export default function ReaderRoleSwitcher({
  context,
  props,
}: UiReactComponentProps<{
  readonly roles?: unknown;
  readonly variant?: "header" | "first-visit";
}>): ReactElement | null {
  const roleSet = readRoleSet(props?.roles) ?? readRoleSet(context.props?.roles) ?? roleSetFromPages(context.pages);
  const current = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultState);
  if (!roleSet) return null;
  if (props?.variant === "first-visit") {
    return <FirstVisit context={context} roleSet={roleSet} state={current} />;
  }
  return <HeaderSwitcher context={context} roleSet={roleSet} state={current} />;
}
