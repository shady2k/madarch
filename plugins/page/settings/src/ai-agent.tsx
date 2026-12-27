import { useEffect, useState, type ReactElement } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext, UiFormFieldProps, UiPageHeaderProps } from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";

type Profile = { id: string; label: string; command?: string };
type Options = { model: readonly { value: string; label?: string }[]; thoughtLevel: readonly { value: string; label?: string }[] };
const list = "ai.settings.profiles";
const options = "ai.settings.config-options";
const read = "ai.settings.policy.get";
const write = "ai.settings.policy.update";
const check = "ai.settings.check-connection";
export function AiAgentSection({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Button = context.component<UiButtonProps>("ui.button");
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [config, setConfig] = useState<Options>();
  const [model, setModel] = useState("");
  const [thought, setThought] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const canRead = context.operations.some((o) => o.name === list) && context.operations.some((o) => o.name === read);
  useEffect(() => {
    if (!canRead) { setLoading(false); return; }
    let alive = true;
    void Promise.all([context.invoke(list, {}, context.signal), context.invoke(read, { workspaceId: context.navigation?.workspaceId }, context.signal)]).then(([rawProfiles, policy]) => {
      if (!alive) return;
      const next = Array.isArray(rawProfiles) ? rawProfiles as Profile[] : [];
      const p = policy as { profileId?: string; model?: string; thoughtLevel?: string };
      setProfiles(next); setProfileId(p.profileId ?? next[0]?.id ?? ""); setModel(p.model ?? ""); setThought(p.thoughtLevel ?? ""); setLoading(false);
    }, () => alive && setLoading(false));
    return () => { alive = false; };
  }, [canRead, context]);
  useEffect(() => {
    if (!profileId) return;
    let alive = true;
    setConfig(undefined); setLoading(true);
    void context.invoke(options, { profileId }, context.signal).then((value) => { if (alive) setConfig(value as Options); }, () => { if (alive) setConfig({ model: [], thoughtLevel: [] }); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [context, profileId]);
  const save = async () => { setSaving(true); await context.invoke(write, { workspaceId: context.navigation?.workspaceId, profileId, model, thoughtLevel: thought }, context.signal).catch(() => undefined); setSaving(false); };
  if (!canRead || profiles.length === 0) return <section className={SECTION_CLS}><Header variant="section" title={t("ai-agent")} /><p className="text-small text-muted">{t("ai-agent-unconfigured")}</p><Button type="button" variant="outline" size="sm" onClick={() => void context.invoke(check, { profileId }, context.signal)}>{t("ai-agent-retry")}</Button></section>;
  const opts = (values: readonly { value: string; label?: string }[] = []) => values.map((v) => ({ value: v.value, label: v.label ?? v.value }));
  return <section className={SECTION_CLS} data-testid="ai-agent-settings"><Header variant="section" title={t("ai-agent")} description={t("ai-agent-desc")} />
    <div className="flex flex-col gap-3"><Field label={t("ai-profile")}><Choice label={t("ai-profile")} value={profileId} options={profiles.map((p) => ({ value: p.id, label: p.label }))} onChange={setProfileId} /></Field>
    <Field label={t("ai-model")}><Choice label={t("ai-model")} value={model} options={opts(config?.model)} onChange={setModel} disabledReason={loading ? t("ai-loading-models") : undefined} /></Field>
    <Field label={t("ai-thought-level")}><Choice label={t("ai-thought-level")} value={thought} options={opts(config?.thoughtLevel)} onChange={setThought} disabledReason={loading ? t("ai-loading-levels") : undefined} /></Field>
    <Button type="button" variant="primary" size="md" disabled={loading || saving} onClick={() => void save()}>{t("save")}</Button></div></section>;
}
