import {
  decodeGraphReadRow,
  type GraphTransaction,
  type Justification,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import type { UiObjectBinding } from "../packages/contracts/ui/src/index.ts";

export const agentGroundingScope: Scope = {
  graphId: "g1",
  subject: "agent-1",
  revision: "1",
  audit: {
    actor: { id: "agent-1", kind: "agent", name: "Agent" },
    effectivePrincipal: { id: "agent-1", revision: "1", scope: { permissions: [] } },
    via: "automation:manual",
  },
};

export function groundingTransaction(rows: readonly Justification[]): GraphTransaction {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    getByIds: (ids) => Promise.resolve(ids.flatMap((id) => byId.get(id) ?? [])),
    liveEdges: (endpoint) =>
      Promise.resolve(
        rows.filter((row) => {
          if (row.revokedAt) return false;
          const fact = decodeGraphReadRow(row)?.fact;
          return fact?.kind === "edge" && (fact.value.fromId === endpoint || fact.value.toId === endpoint);
        }),
      ),
    upsert: () => Promise.reject(new Error("Unexpected graph fixture write")),
    receipt: () => Promise.reject(new Error("Unexpected graph fixture receipt")),
    record: () => Promise.reject(new Error("Unexpected graph fixture record")),
  };
}

export function groundingBinding(owner: string, entityKind: string): UiObjectBinding {
  return {
    owner,
    entityKind,
    listOperation: `${owner}.list`,
    detail: { operation: `${owner}.get`, idField: "id", inputField: "id" },
    collection: { space: "Entities", label: owner, columns: [], locales: {} },
    canUpdate: false,
  };
}
