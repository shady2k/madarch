import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { useRef, useState } from "react";
import { t } from "./messages.ts";

interface Relation {
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
}

interface RelationWriteOptions {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly action: "link" | "unlink";
  readonly onCommitted: () => void;
}

function relationDetail(context: UiComponentContext, prefix: string) {
  const detail = context.operations.find(({ name }) => name === `${prefix}.list`)?.collection?.detail;
  return (
    detail ?? { operation: `${prefix}.get`, inputField: "id", outgoingField: "outgoing", incomingField: "incoming" }
  );
}

async function relationExists({ context, prefix, entityId }: RelationWriteOptions, relation: Relation) {
  const detail = relationDetail(context, prefix);
  const result = record(await context.invoke(detail.operation, { [detail.inputField]: entityId }, context.signal));
  const outgoing = result?.[detail.outgoingField ?? "outgoing"];
  const incoming = result?.[detail.incomingField ?? "incoming"];
  if (!Array.isArray(outgoing) || !Array.isArray(incoming)) throw new Error("Missing relation fields");
  const rows: readonly unknown[] = relation.fromId === entityId ? outgoing : incoming;
  return rows.map(readRelation).some((edge) => sameRelation(edge, relation));
}

function readRelation(value: unknown): Relation {
  const edge = record(value);
  if (typeof edge?.fromId !== "string" || typeof edge.toId !== "string" || typeof edge.relationType !== "string") {
    throw new Error("Invalid relation list item");
  }
  return { fromId: edge.fromId, toId: edge.toId, relationType: edge.relationType };
}

function sameRelation(left: Relation, right: Relation) {
  return left.fromId === right.fromId && left.toId === right.toId && left.relationType === right.relationType;
}

const writeErrors = {
  rolled_back: () => t("write-rolled-back"),
  unknown: () => t("write-unknown"),
  retry: () => t("relation-write-retry"),
  unreadable: () => t("write-check-failed"),
};

type Attempt = Relation & { readonly requestId: string };
type Phase = "idle" | "check" | "retry";

async function resolveAttempt(options: RelationWriteOptions, input: Attempt, phase: Phase) {
  const { action, context, prefix } = options;
  if (phase !== "check") {
    return invokeFormWrite(() => context.invoke(`${prefix}.relation.${action}`, input, context.signal));
  }
  try {
    return (await relationExists(options, input)) === (action === "link") ? "committed" : "retry";
  } catch {
    return "unreadable";
  }
}

export function useRelationWrite(options: RelationWriteOptions) {
  const attempt = useRef<Attempt | null>(null);
  const pending = useRef(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (relation?: Relation) => {
    if (pending.current) return;
    if (!attempt.current && relation) attempt.current = { ...relation, requestId: createRequestId() };
    const input = attempt.current;
    if (!input) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      const outcome = await resolveAttempt(options, input, phase);
      const nextPhase = phaseAfter(outcome);
      if (nextPhase === "idle") attempt.current = null;
      setPhase(nextPhase);
      if (outcome === "committed") options.onCommitted();
      else setError(outcome === "rejected" ? rejectionMessage(options.action) : writeErrors[outcome]());
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  return { error, phase, saving, locked: saving || phase !== "idle", run };
}

function phaseAfter(outcome: Awaited<ReturnType<typeof resolveAttempt>>): Phase {
  if (outcome === "unknown" || outcome === "unreadable") return "check";
  return outcome === "retry" ? "retry" : "idle";
}

function rejectionMessage(action: RelationWriteOptions["action"]) {
  return action === "link" ? t("relation-add-failed") : t("unlink-failed");
}

export function UnlinkRecovery({
  context,
  unlink,
}: {
  readonly context: UiComponentContext;
  readonly unlink: ReturnType<typeof useRelationWrite>;
}) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {unlink.error ? <Alert variant="problem">{unlink.error}</Alert> : null}
      {unlink.phase !== "idle" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={unlink.saving}
          onClick={() => {
            void unlink.run();
          }}
        >
          {unlink.phase === "check" ? t("check-write") : t("retry-unlink")}
        </Button>
      ) : null}
    </>
  );
}
