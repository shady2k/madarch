import { Minimatch } from 'minimatch';

/** Compile repository-relative path patterns once for repeated matching. */
export function compilePatterns(patterns: readonly string[]): (path: string) => boolean {
  const compiled = patterns.map(pattern => {
    let at = 0;
    while (pattern[at] === '!') at++;
    const relative = pattern[at] === '/' ? pattern.slice(0, at) + pattern.slice(at + 1) : pattern;
    // Preserve the old matcher's literal brackets and non-segment globstars.
    const literal = Array.from(relative, char => char === '[' ? '[[]' : char === ']' ? '[]]' : char).join('');
    const segments = literal.split('/');
    const compatible = segments.map(segment => {
      if (segment === '**' || !segment.endsWith('**') || segment === '') return segment;
      const prefix = segment.slice(0, -2);
      return `{${prefix}*,${prefix}*/**}`;
    }).join('/');
    return new Minimatch(compatible, {
      dot: true, matchBase: false, nocase: false, nocomment: true,
    });
  });
  return path => compiled.some(pattern => pattern.match(path));
}
