import { Kind, type DocumentNode, type FieldNode, type SelectionSetNode } from 'graphql';
import type { ComposedSection } from '../page-contract/compose.js';

function field(set: SelectionSetNode | undefined, name: string): FieldNode | undefined {
  return set?.selections.find((selection): selection is FieldNode =>
    selection.kind === Kind.FIELD && selection.name.value === name
    && (selection.alias === undefined || selection.alias.value === name) && !selection.directives?.length);
}

/** The published query must supply the shape consumed by the paged ERD reader. */
export function erdProjectionProblem(document: DocumentNode, section: ComposedSection, variables: Readonly<Record<string, unknown>>): string | undefined {
  if (section.params['renderer'] !== 'archify') return 'an ERD diagram must select the Archify renderer';
  const operation = document.definitions.find(definition => definition.kind === Kind.OPERATION_DEFINITION);
  const selections = operation?.selectionSet.selections;
  const root = selections?.[0];
  if (section.on !== 'root' || selections?.length !== 1 || root?.kind !== Kind.FIELD
    || root.name.value !== 'relationProjection' || root.alias?.value !== section.alias || root.directives?.length) {
    return 'the diagram must read one root relationProjection';
  }
  const binds = (name: string, variable: string): boolean =>
    root.arguments?.some(argument => argument.name.value === name && argument.value.kind === Kind.VARIABLE
      && argument.value.name.value === variable) ?? false;
  if (!binds('id', 'id') || !binds('after', `${section.id}_after`)) {
    return 'the diagram must read its own entity and bind its section cursor';
  }
  const first = root.arguments?.find(argument => argument.name.value === 'first')?.value;
  const size = first?.kind === Kind.INT ? Number(first.value)
    : first?.kind === Kind.VARIABLE ? variables[first.name.value] : undefined;
  // Omission and null use the graph default. A zero-length page cannot advance the cursor.
  if (size != null && (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 200)) {
    return 'the relationProjection first argument must be an integer from 1 to 200';
  }
  const pageInfo = field(root.selectionSet, 'pageInfo')?.selectionSet;
  const edges = field(root.selectionSet, 'edges')?.selectionSet;
  const row = field(edges, 'node')?.selectionSet;
  const entity = field(row, 'entity')?.selectionSet;
  if (['endCursor', 'hasNextPage'].some(name => field(pageInfo, name) === undefined)
    || ['rowType', 'ownerId', 'edgeId', 'discriminator', 'fromId', 'toId'].some(name => field(row, name) === undefined)
    || ['id', 'kind', 'label'].some(name => field(entity, name) === undefined)) {
    return 'the relationProjection must select pageInfo { endCursor hasNextPage } and edges { node { rowType ownerId edgeId discriminator fromId toId entity { id kind label } } }';
  }
}
