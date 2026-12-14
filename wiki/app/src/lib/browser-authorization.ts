/** The server matches this token to the HttpOnly session for same-origin writes. */
export function browserCsrfHeader(): Record<string, string> {
  const cookie = globalThis.document?.cookie.split('; ').find(part => part.startsWith('madarch-csrf='));
  return cookie === undefined ? {} : { 'x-madarch-csrf': cookie.slice('madarch-csrf='.length) };
}
