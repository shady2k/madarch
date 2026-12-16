const darkScheme = '(prefers-color-scheme: dark)';

export function colorScheme(): 'light' | 'dark' {
  const chosen = document.documentElement.dataset['theme'];
  if (chosen === 'light' || chosen === 'dark') return chosen;
  return window.matchMedia(darkScheme).matches ? 'dark' : 'light';
}

/** A diagram responds to both the toolbar's setting and changes to the system setting. */
export function watchColorScheme(onChange: () => void): () => void {
  const system = window.matchMedia(darkScheme);
  const root = new MutationObserver(onChange);
  root.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  system.onchange = onChange;
  return () => {
    root.disconnect();
    system.onchange = null;
  };
}
