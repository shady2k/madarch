import { Kind, parse, print, type FieldNode, type SelectionNode, type SelectionSetNode, type ValueNode } from 'graphql';
import { readTemplate, upgradeLegacyDiagram } from '../page-contract/template.js';
import { CATALOG_FILES } from '../knowledge/catalog-assets.js';

function selectionKey(node: SelectionNode): string {
  if (node.kind === Kind.FIELD) return `field:${node.alias?.value ?? node.name.value}`;
  if (node.kind === Kind.INLINE_FRAGMENT) return `on:${node.typeCondition?.name.value ?? ''}`;
  return `fragment:${node.name.value}`;
}

/** Keep the authored selectors and add the fields the new renderer reads. */
function addSelections(held: SelectionSetNode, stock: SelectionSetNode): SelectionSetNode {
  const additions = new Map(stock.selections.map(node => [selectionKey(node), node]));
  const selections = held.selections.map(node => {
    const key = selectionKey(node);
    const add = additions.get(key);
    additions.delete(key);
    if (node.kind === Kind.FRAGMENT_SPREAD || add === undefined || add.kind === Kind.FRAGMENT_SPREAD
      || node.selectionSet === undefined || add.selectionSet === undefined) return node;
    return { ...node, selectionSet: addSelections(node.selectionSet, add.selectionSet) };
  });
  return { ...held, selections: [...selections, ...additions.values()] };
}

function projection(query: string): FieldNode | undefined {
  const operation = parse(`{ ${query} }`).definitions[0];
  if (operation?.kind !== Kind.OPERATION_DEFINITION || operation.selectionSet.selections.length !== 1) return undefined;
  const field = operation.selectionSet.selections[0];
  if (field?.kind === Kind.FIELD && field.name.value === 'relationProjection') return field;
}

function upgradedQuery(authored: string, stock: string): string {
  try {
    const held = projection(authored);
    const added = projection(stock);
    if (held?.selectionSet === undefined || added?.selectionSet === undefined) return authored;
    const linkFields = added.arguments?.find(argument => argument.name.value === 'linkFields');
    const argumentsOf = [...(held.arguments ?? [])];
    const at = argumentsOf.findIndex(argument => argument.name.value === 'linkFields');
    const present = argumentsOf[at];
    if (linkFields !== undefined && present === undefined) argumentsOf.push(linkFields);
    if (present?.value.kind === Kind.LIST && linkFields?.value.kind === Kind.LIST) {
      const values = new Map<string, ValueNode>(present.value.values.map(value => [print(value), value]));
      for (const value of linkFields.value.values) values.set(print(value), value);
      argumentsOf[at] = { ...present, value: { ...present.value, values: [...values.values()] } };
    }
    return print({ ...held, arguments: argumentsOf, selectionSet: addSelections(held.selectionSet, added.selectionSet) });
  } catch {
    // Leave an authored query that cannot be parsed to the template diagnostics.
    return authored;
  }
}

/**
 * Adapt the two previously shipped diagram bindings while reading published templates.
 * The product's authored YAML and its pinned graph evidence keep their original bytes.
 */
export function upgradeStockErd(name: string, body: string): string {
  if ((name !== 'code-database' && name !== 'code-table') || !body.includes('entity-relations')) return body;
  const stock = readTemplate(CATALOG_FILES[`templates/pages/${name}.yaml`]!, { name }).template;
  const query = stock?.sections.find(section => section.id === 'diagram')?.query;
  return query === undefined ? body : upgradeLegacyDiagram(body, name, authored => upgradedQuery(authored, query));
}
