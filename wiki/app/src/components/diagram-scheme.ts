/**
 * The scheme on screen (madarch-47vw.15): the palette is read from the kit's tokens when a picture is drawn, so a picture
 * drawn in one scheme is drawn again in the other. One hook for every renderer, so they all follow the same change.
 */
import { useEffect, useState } from 'react';

const QUERY = '(prefers-color-scheme: dark)';

export function schemeOnScreen(): 'light' | 'dark' {
  return window.matchMedia(QUERY).matches ? 'dark' : 'light';
}

export function useScheme(): 'light' | 'dark' {
  const [scheme, setScheme] = useState<'light' | 'dark'>(schemeOnScreen);
  useEffect(() => {
    const query = window.matchMedia(QUERY);
    const onChange = (): void => setScheme(query.matches ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return scheme;
}
