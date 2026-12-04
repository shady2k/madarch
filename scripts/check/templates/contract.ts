/**
 * The page contract's static rules, read by `bun run check:catalog` (ALX-2784, PR B): a product's template files are read
 * with the reader and the resolver a served page uses, so the gate and the page say the same thing about the same file,
 * without a fill and without a database.
 *
 * Two rules stand here rather than in the server's own template check, because they are the gate's: a page's picture is
 * its `diagram` section and no template replaces it with a component of its own, and a page states its facts in one grid.
 * The placeholder query rule (`placeholderQueries`) is the server's too, and is read from where the server keeps it.
 */
import { resolveTemplate, type PageSection, type TemplateFile } from '../../../src/page-contract/template.js';
import type { TemplateFinding } from '../../../src/page-contract/validate.js';
import { placeholderQueries } from '../../../src/graph/template-check.js';

/**
 * The sections of a resolved page that stand one after the other and both draw a facts grid (ALX-2784, PR B): a page
 * states its facts in one grid, and a second grid under the first one's heading is the row that reads out of place (the
 * database page's «Индексов 13», ALX-2784). A title does not lift the rule (ALX-2806, finding 2): two grids one after the
 * other read as one list however the second is titled, so a page that needs both rows states them in one grid or places a
 * section of its own between them. The rule reads the page after inheritance, so a grid a template adds beside an
 * inherited one is caught where it stands.
 */
export function adjacentFactsSections(files: readonly TemplateFile[]): TemplateFinding[] {
  const findings: TemplateFinding[] = [];
  const byName = new Map<string, TemplateFile>(files.map((file) => [file.name, file]));
  for (const file of files) {
    const resolved = resolveTemplate(file.name, byName).resolved;
    if (resolved === undefined) continue;
    for (let at = 1; at < resolved.sections.length; at += 1) {
      const previous = resolved.sections[at - 1]!;
      const section = resolved.sections[at]!;
      if (previous.component !== 'facts' || section.component !== 'facts') continue;
      findings.push({
        file: section.file ?? file.file,
        line: section.line,
        path: `sections.${section.id}`,
        message: `the sections "${previous.id}" and "${section.id}" both draw the facts component and stand one after the other: a second facts grid reads as rows of the same list, so its facts join the first section's rows or a section of the page's own stands between them`,
      });
    }
  }
  return findings;
}

/**
 * The template files that replace the page's standard diagram section with another component (ALX-2784, PR B): a page's
 * picture is its `diagram` section, drawn by a registered renderer (decision 0036, sections 7 and 8), and a template that
 * swaps that section for a component of its own draws a second renderer nobody registered. The rule reads the section a
 * template replaces, never the id it chooses, so renaming the section does not slip past it.
 */
export function diagramReplacementFindings(files: readonly TemplateFile[]): TemplateFinding[] {
  const findings: TemplateFinding[] = [];
  const byName = new Map<string, TemplateFile>(files.map((file) => [file.name, file]));
  /** The section a template inherits under an id: the nearest one the chain below it states. */
  const inherited = (name: string, id: string): PageSection | undefined => {
    const seen = new Set<string>();
    let cursor = byName.get(name)?.extends;
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      const template = byName.get(cursor);
      if (template === undefined) return undefined;
      const held = template.sections.find((section) => section.id === id);
      if (held !== undefined) return held;
      cursor = template.extends;
    }
    return undefined;
  };
  for (const file of files) {
    for (const section of file.sections) {
      if (!section.replace) continue;
      const held = inherited(file.name, section.id);
      if (held?.component !== 'diagram' || section.component === 'diagram') continue;
      findings.push({
        file: file.file,
        line: section.line,
        path: `sections.${section.id}`,
        message: `the section "${section.id}" replaces the page's diagram with the "${section.component}" component: a page's picture is its diagram section, drawn by a registered renderer, and a template states its own picture in the section it inherits rather than replacing it with a component of its own`,
      });
    }
  }
  return findings;
}

/**
 * Every static finding a product's template files owe (ALX-2784, PR B), read without a graph and without a fill: the files'
 * own findings, their inheritance's, the placeholder queries and the two rules above. `check-catalog` runs it over the
 * starter set `madarch init` writes and over a product folder it is given, and the server's own template check keeps the
 * GraphQL validation beside it.
 */
export function templateContractFindings(files: readonly TemplateFile[], own: readonly TemplateFinding[]): TemplateFinding[] {
  const byName = new Map<string, TemplateFile>(files.map((file) => [file.name, file]));
  const findings: TemplateFinding[] = [...own, ...placeholderQueries(files)];
  for (const file of files) findings.push(...resolveTemplate(file.name, byName).findings);
  findings.push(...diagramReplacementFindings(files), ...adjacentFactsSections(files));
  // One finding per file, line and message: a base template used by many kinds says each thing once.
  const seen = new Set<string>();
  return findings.filter((one) => {
    const key = `${one.file}\u0000${String(one.line)}\u0000${one.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
