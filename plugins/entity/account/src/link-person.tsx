import { useCallback, useEffect, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiObjectCardContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface PersonOption {
  readonly id: string;
  readonly label: string;
}

interface ActiveLink {
  readonly relationType: "belongsTo" | "maintainedBy";
  readonly fromId: string;
  readonly toId: string;
  readonly personLabel: string;
}

type State =
  | { readonly status: "loading" | "error" }
  | {
      readonly status: "ready";
      readonly relationType: "belongsTo" | "maintainedBy";
      readonly people: readonly PersonOption[];
      readonly links: readonly ActiveLink[];
    };

const strOf = (obj: Readonly<Record<string, unknown>> | undefined, key: string): string =>
  typeof obj?.[key] === "string" ? obj[key] : "";

function relationForAccountKind(kind: string): "belongsTo" | "maintainedBy" {
  return kind === "bot" || kind === "service" ? "maintainedBy" : "belongsTo";
}

async function readPeople(ctx: UiComponentContext, signal: AbortSignal): Promise<PersonOption[]> {
  const options: PersonOption[] = [];
  for (let offset = 0; ; ) {
    const res = record(await ctx.invoke("person.list", { offset, limit: 200 }, signal));
    if (!Array.isArray(res?.items) || typeof res.total !== "number") throw new Error(t("link-unavailable"));
    for (const raw of res.items) {
      const item = record(raw);
      const id = strOf(item, "id");
      const name = strOf(item, "name") || strOf(item, "handle") || strOf(item, "email") || id;
      if (id) options.push({ id, label: name });
    }
    offset += res.items.length;
    if (offset >= res.total || !res.items.length) return options;
  }
}

async function loadState(ctx: UiComponentContext, card: UiObjectCardContext, signal: AbortSignal): Promise<State> {
  if (!ctx.operations.some((o) => o.name === "person.list")) return { status: "error" };
  const [detailRaw, relsRaw, people] = await Promise.all([
    ctx.invoke("account.get", { id: card.id }, signal),
    ctx.invoke("account.relation.list", { entityId: card.id, direction: "out" }, signal),
    readPeople(ctx, signal),
  ]);
  const detail = record(detailRaw);
  const relationType = relationForAccountKind(strOf(detail, "kind"));
  const peopleById = new Map(people.map((person) => [person.id, person.label]));
  const relItems = Array.isArray(record(relsRaw)?.items) ? (record(relsRaw)?.items as unknown[]) : [];
  const links: ActiveLink[] = [];
  for (const raw of relItems) {
    const edge = record(raw);
    const rel = strOf(edge, "relationType");
    const fromId = strOf(edge, "fromId");
    const toId = strOf(edge, "toId");
    if ((rel === "belongsTo" || rel === "maintainedBy") && fromId && toId) {
      links.push({ relationType: rel, fromId, toId, personLabel: peopleById.get(toId) ?? toId });
    }
  }
  return { status: "ready", relationType, people, links };
}

function relationLabel(relationType: "belongsTo" | "maintainedBy"): string {
  return relationType === "maintainedBy" ? t("link-relation-maintainedBy") : t("link-relation-belongsTo");
}

function LinkPersonBody(p: {
  readonly context: UiComponentContext;
  readonly card: UiObjectCardContext;
  readonly state: State;
  readonly onChanged: () => void;
}): ReactElement {
  const [selectedPersonId, setSelectedPersonId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const { state } = p;

  if (state.status !== "ready") {
    if (state.status === "loading") return <p className="m-0 text-small text-muted">{t("loading")}</p>;
    return <Alert variant="problem">{t("link-unavailable")}</Alert>;
  }

  const { relationType, people, links } = state;
  const unlinkedText = relationType === "maintainedBy" ? t("link-unlinked-bot") : t("link-unlinked-user");
  const value = selectedPersonId || people[0]?.id || "";

  const handleLink = async () => {
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    const input = { relationType, fromId: p.card.id, toId: value, requestId: createRequestId() };
    const outcome = await invokeFormWrite(() => p.context.invoke("account.relation.link", input, p.context.signal));
    setBusy(false);
    if (outcome === "committed") p.onChanged();
    else setError(t("link-failed"));
  };

  const handleUnlink = async (link: ActiveLink) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const input = {
      relationType: link.relationType,
      fromId: link.fromId,
      toId: link.toId,
      requestId: createRequestId(),
    };
    const outcome = await invokeFormWrite(() => p.context.invoke("account.relation.unlink", input, p.context.signal));
    setBusy(false);
    if (outcome === "committed") p.onChanged();
    else setError(t("link-failed"));
  };

  return (
    <div className="flex flex-col gap-3">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      {links.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {links.map((link) => (
            <li key={`${link.relationType}:${link.toId}`} className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge>{relationLabel(link.relationType)}</Badge>
                <span className="text-small">{link.personLabel}</span>
              </div>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void handleUnlink(link)}>
                {t("unlink-action")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-small text-secondary">{unlinkedText}</p>
      )}
      {!links.length && people.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Choice
            label={t("link-placeholder")}
            value={value}
            options={people.map((person) => ({ value: person.id, label: person.label }))}
            onChange={setSelectedPersonId}
          />
          <Button type="button" size="sm" disabled={busy || !value} onClick={() => void handleLink()}>
            {t("link-action")}
          </Button>
        </div>
      ) : !links.length ? (
        <p className="m-0 text-small text-muted">{t("no-people")}</p>
      ) : null}
    </div>
  );
}

export default function AccountLinkPersonBlock({ context }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const [state, setState] = useState<State>({ status: "loading" });
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const key = `${card?.id ?? ""}:${String(card?.revision ?? "")}:${String(reloadTick)}`;

  useEffect(() => {
    if (!card) return;
    const ctrl = new AbortController();
    const abort = () => {
      ctrl.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    void loadState(context, card, ctrl.signal).then(
      (next) => {
        if (!ctrl.signal.aborted) setState(next);
      },
      () => {
        if (!ctrl.signal.aborted) setState({ status: "error" });
      },
    );
    return () => {
      ctrl.abort();
      context.signal.removeEventListener("abort", abort);
    };
  }, [context, card, key]);

  if (!card) return null;
  const Card = context.component("ui.card");
  return (
    <Card
      variant="reading"
      title={t("link-block")}
      content={<LinkPersonBody context={context} card={card} state={state} onChanged={reload} />}
    />
  );
}
