import { input, profileInput, policyInput } from "./settings.operation-schemas.ts";
import type { AiProfile, AiStore } from "@madarch/contract-ai";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { AiProvider } from "@madarch/contract-ai";

export type Profile = {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly driverId: string;
};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const workspace = (ctx: OperationContext) => ctx.workspaceId;
const profileList = (profiles: readonly Profile[]): readonly AiProfile[] =>
  profiles.map(({ id, label, command }) => ({ id, label, command }));
export function aiSettingsOperations(
  store: AiStore,
  providers: ReadonlyMap<string, AiProvider>,
  profiles: readonly Profile[],
): OperationProvider {
  const find = (id: string) => profiles.find((p) => p.id === id);
  const operations = [...policyOperations(store, profiles), ...profileOperations(providers, find)];
  return { owner: "ai-settings", prefix: "ai", operations };
}

function policyOperations(store: AiStore, profiles: readonly Profile[]): OperationSpec[] {
  return [
    {
      name: "ai.settings.profiles",
      description: "List ACP profiles",
      locales: { en: { title: "List ACP profiles" }, ru: { title: "Список профилей ACP" } },
      permission: "workspace.read",
      scope: "workspace",
      mode: "read",
      inputSchema: input,
      handler: () => Promise.resolve(profileList(profiles)),
    },
    {
      name: "ai.settings.policy.get",
      description: "Read AI policy",
      locales: { en: { title: "Read AI policy" }, ru: { title: "Политика ИИ" } },
      permission: "workspace.read",
      scope: "workspace",
      mode: "read",
      inputSchema: input,
      handler: async (_, c) =>
        (await store.loadPolicy(workspace(c), c.signal)) ?? {
          workspaceId: workspace(c),
          enabled: false,
          timeoutMs: 900000,
          maxTurns: 100,
        },
    },
    policyUpdate(store, profiles),
  ];
}

const POLICY_UPDATE_META = {
  name: "ai.settings.policy.update",
  description: "Update AI policy",
  locales: { en: { title: "Update AI policy" }, ru: { title: "Изменение политики ИИ" } },
} as const;

function policyUpdate(store: AiStore, profiles: readonly Profile[]): OperationSpec {
  return {
    ...POLICY_UPDATE_META,
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: policyInput,
    handler: async (raw, c) => {
      const v = raw as {
        profileId: string;
        model?: string;
        thoughtLevel?: string;
        enabled: boolean;
        timeoutMs: number;
        maxTurns: number | null;
      };
      const profile = profiles.find(({ id }) => id === v.profileId);
      if (!profile) throw new Error("ACP profile unavailable");
      const { maxTurns: previousLimit, ...current } = (await store.loadPolicy(workspace(c), c.signal)) ?? {};
      void previousLimit;
      if (!store.savePolicy) throw new Error("AI storage is read-only");
      await store.savePolicy(
        {
          ...current,
          workspaceId: workspace(c),
          enabled: v.enabled,
          timeoutMs: v.timeoutMs,
          ...(v.maxTurns === null ? {} : { maxTurns: v.maxTurns }),
          profileId: profile.id,
          driverId: profile.driverId,
          model: text(v.model),
          thoughtLevel: text(v.thoughtLevel),
        },
        c.signal,
      );
      return { outcome: "committed" };
    },
  };
}

function profileOperations(
  providers: ReadonlyMap<string, AiProvider>,
  find: (id: string) => Profile | undefined,
): OperationSpec[] {
  const discover: OperationSpec["handler"] = async (raw, ctx) => {
    const profile = find(text((raw as Record<string, unknown>).profileId));
    const provider = profile && providers.get(profile.driverId);
    if (!profile || !provider?.getConfigOptions) throw new Error("ACP profile unavailable");
    return await provider.getConfigOptions(profile.id, ctx.signal);
  };
  return [
    {
      name: "ai.settings.config-options",
      description: "Read ACP config options",
      locales: { en: { title: "Read ACP config options" }, ru: { title: "Параметры конфигурации ACP" } },
      permission: "workspace.read",
      scope: "workspace",
      mode: "read",
      inputSchema: profileInput,
      handler: discover,
    },
    {
      name: "ai.settings.check-connection",
      description: "Check ACP connection",
      locales: { en: { title: "Check ACP connection" }, ru: { title: "Проверка подключения ACP" } },
      permission: "workspace.read",
      scope: "workspace",
      mode: "read",
      inputSchema: profileInput,
      handler: async (raw, ctx) => {
        await discover(raw, ctx);
        return true;
      },
    },
  ];
}
