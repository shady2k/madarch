import type { KindsManifest } from '../product/manifest/kinds.js';

export function constitutionBindings(manifest: KindsManifest | undefined) {
  const bindings = manifest?.semanticBindings;
  const source = bindings?.get('agent-instructions');
  const product = bindings?.get('instruction-workspace');
  const workspaceName = product?.fields['workspaceName'];
  const parent = source?.edges?.['owner'];
  const links = source?.edges?.['rules'];
  if (source === undefined || product === undefined || workspaceName === undefined || parent === undefined) return undefined;
  const rules = ['instruction-principle', 'instruction-practice', 'instruction-convention'].flatMap(role => {
    const binding = bindings?.get(role);
    return binding === undefined ? [] : [binding];
  });
  const kinds = new Set([source.kind, product.kind, parent.kind, ...rules.map(rule => rule.kind)]);
  if (links !== undefined) kinds.add(links.kind);
  return { source, product, workspaceName, parent, links, rules, kinds };
}
