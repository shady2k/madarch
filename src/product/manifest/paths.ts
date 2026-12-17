/**
 * Where a product's declarations stand in its repository (madarch-56a80): the paths the manifest layer reads and
 * writes.
 *
 * They are data and stand apart from the readers, because a reader that names a path must not pull another reader:
 * `fill-config.ts` lists the files a fill's manifest read ensures, and importing the workflow reader for one path
 * closed a cycle between the workflow check and the fill's stage registry. A path is a contract constant; the reader
 * of the file is not.
 */

/** The product's workflows: the engine stage ids each workflow runs. */
export const WORKFLOWS_FILE = 'madarch/workflows.yaml';

/** Product-authored page templates, relative to the product checkout. */
export const PRODUCT_TEMPLATES_FOLDER = 'templates';

/** Parses `<group>/<subgroup>/<kind>.yaml` below the kinds folder into its kind name and path segments. */
export function kindDeclarationAtPath(
  path: string,
  kindsFolder = 'madarch/kinds',
): { readonly name: string; readonly segments: readonly [string, string, string] } | undefined {
  const prefix = kindsFolder.endsWith('/') ? kindsFolder : `${kindsFolder}/`;
  if (!path.startsWith(prefix)) return undefined;
  const segments = path.slice(prefix.length).split('/');
  const leaf = segments.at(-1)!;
  if (segments.length !== 3 || !leaf.endsWith('.yaml') || leaf === '.yaml' || segments.some((segment) => segment === '')) {
    return undefined;
  }
  return {
    name: leaf.slice(0, -'.yaml'.length),
    segments: [segments[0]!, segments[1]!, leaf],
  };
}
