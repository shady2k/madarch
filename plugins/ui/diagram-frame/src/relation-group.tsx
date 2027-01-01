import type { ReactElement } from "react";
import type { UiDiagramRelationGroup } from "@madarch/contract-ui";

function RelationGroupCard({ group }: { readonly group: UiDiagramRelationGroup }): ReactElement {
  return (
    <section>
      <header>
        <b>{group.heading}</b>
        <span>{group.targets.length}</span>
      </header>
      <div className="tf-list">
        {group.targets.map((target) =>
          target.href ? (
            <a key={target.id} href={target.href}>
              {target.label}
            </a>
          ) : (
            <span key={target.id}>{target.label}</span>
          ),
        )}
      </div>
    </section>
  );
}

function RelationGroupOrigin({ origin }: { readonly origin: string }): ReactElement {
  return <strong>{origin}</strong>;
}

function RelationGroupArrow({ relation }: { readonly relation: string }): ReactElement {
  return (
    <div className="tf-arrow">
      <span>{relation}</span>
    </div>
  );
}

export function DiagramRelationGroup({ group }: { readonly group: UiDiagramRelationGroup }): ReactElement {
  const inverse = group.direction === "inverse";
  return (
    <div className="type-fan-container">
      <div className="type-fan" data-testid="type-relation-group" data-direction={group.direction}>
        {inverse ? (
          <>
            <RelationGroupCard group={group} />
            <RelationGroupArrow relation={group.relation} />
            <RelationGroupOrigin origin={group.origin} />
          </>
        ) : (
          <>
            <RelationGroupOrigin origin={group.origin} />
            <RelationGroupArrow relation={group.relation} />
            <RelationGroupCard group={group} />
          </>
        )}
      </div>
    </div>
  );
}

export function DiagramRelationGroups({
  groups,
}: {
  readonly groups: readonly UiDiagramRelationGroup[];
}): ReactElement {
  return (
    <div className="type-fan-stack" data-testid="type-relation-groups">
      {groups.map((group) => (
        <DiagramRelationGroup key={group.id} group={group} />
      ))}
    </div>
  );
}
