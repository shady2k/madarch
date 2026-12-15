import { fillAccessToken } from './credentials.js';

export const ATTEMPT_CONTEXT_FIELDS = ['MADARCH_API_URL', 'MADARCH_RUN_TOKEN', 'MADARCH_RUN_ID', 'MADARCH_UNIT_ID'] as const;

export function attemptEndpoint(env: NodeJS.ProcessEnv): URL {
  const address = env.MADARCH_API_URL;
  let url: URL;
  try {
    url = new URL(address ?? '');
  } catch {
    throw new Error('the endpoint is missing or invalid');
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port === ''
    || (address !== url.origin && address !== url.origin + '/')) {
    throw new Error('the endpoint must be an HTTP origin on 127.0.0.1 with an explicit port');
  }
  return url;
}

/** A scoped executable or any attempt identity requires the complete run context before CLI dispatch. */
export function hasAttemptContext(env: NodeJS.ProcessEnv, executable: string): boolean {
  const scoped = executable === '/runtime/madarch' || executable === '/runtime/bun';
  if (!scoped && ATTEMPT_CONTEXT_FIELDS.slice(2).every(name => env[name] === undefined)) return false;
  if (!fillAccessToken.safeParse(env.MADARCH_RUN_TOKEN).success) throw new Error('the attempt token is missing or invalid');
  for (const name of ['MADARCH_RUN_ID', 'MADARCH_UNIT_ID'] as const) {
    const value = env[name];
    if (!value?.trim() || [...value].some(character => character < ' ' || character === '\x7f')) {
      throw new Error(`${name} is missing or invalid`);
    }
  }
  attemptEndpoint(env);
  return true;
}
