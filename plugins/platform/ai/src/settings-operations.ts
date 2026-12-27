import type { AiProfile, AiStore } from "@madarch/contract-ai";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { AiHost } from "./access.ts";
import type { AiProvider } from "@madarch/contract-ai";

export type Profile = AiProfile & { readonly driverId: string };
const input = { type: "object", additionalProperties: false } as const;
const workspace = (ctx: OperationContext) => ctx.workspaceId;
const profileList = (profiles: readonly Profile[]): readonly AiProfile[] => profiles.map(({ id, label, command }) => ({ id, label, command }));
export function aiSettingsOperations(_host: AiHost, store: AiStore | undefined, providers: ReadonlyMap<string, AiProvider>, profiles: readonly Profile[]): OperationProvider {
  const find = (id: string) => profiles.find((p) => p.id === id);
  const ops: OperationSpec[] = [
    { name: "ai.settings.profiles", description: "List ACP profiles", permission: "workspace.read", scope: "workspace", mode: "read", inputSchema: input, handler: async () => profileList(profiles) },
    { name: "ai.settings.policy.get", description: "Read AI policy", permission: "workspace.read", scope: "workspace", mode: "read", inputSchema: input, handler: async (_, c) => (await store?.loadPolicy(workspace(c), c.signal)) ?? { workspaceId: workspace(c), enabled: false, timeoutMs: 900000, maxTurns: 100 } },
    { name: "ai.settings.policy.update", description: "Update AI policy", permission: "workspace.update-settings", scope: "workspace", mode: "write", inputSchema: input, handler: async (raw, c) => { const v = raw as Record<string, unknown>; const current = await store?.loadPolicy(workspace(c), c.signal); if (!store) throw new Error("AI storage unavailable"); await store.savePolicy?.({ ...(current ?? { workspaceId: workspace(c), enabled: true, timeoutMs: 900000 }), profileId: String(v.profileId ?? ""), model: String(v.model ?? ""), thoughtLevel: String(v.thoughtLevel ?? "") }, c.signal); return { outcome: "committed" }; } },
    { name: "ai.settings.config-options", description: "Read ACP config options", permission: "workspace.read", scope: "workspace", mode: "read", inputSchema: input, handler: async (raw, _c) => { const p = find(String((raw as Record<string, unknown>).profileId ?? "")); if (!p || !providers.has(p.driverId)) throw new Error("ACP profile unavailable"); return { model: [], thoughtLevel: [] }; } },
    { name: "ai.settings.check-connection", description: "Check ACP connection", permission: "workspace.read", scope: "workspace", mode: "read", inputSchema: input, handler: async (raw) => Boolean(find(String((raw as Record<string, unknown>).profileId ?? ""))) },
  ];
  return { owner: "platform.ai", prefix: "ai.settings", operations: ops };
}
