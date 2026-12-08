import { Minimatch } from 'minimatch';

/** Compile repository-relative path patterns once for repeated matching. */
export function compilePatterns(patterns: readonly string[]): (path: string) => boolean {
  const compiled = patterns.map(pattern => {
    let at = 0;
    while (pattern[at] === '!') at++;
    const relative = pattern[at] === '/' ? pattern.slice(0, at) + pattern.slice(at + 1) : pattern;
    return new Minimatch(relative, {
    dot: true, matchBase: false, nocase: false,
    });
  });
  return path => compiled.some(pattern => pattern.match(path));
}
