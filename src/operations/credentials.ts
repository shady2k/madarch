import { z } from 'zod';

export const loginCode = z.base64url().length(43);
export const cliAccessPrefix = 'mda_';
export const cliAccessToken = z.string().startsWith(cliAccessPrefix)
  .refine(value => loginCode.safeParse(value.slice(cliAccessPrefix.length)).success);
export const fillAccessToken = z.string().length(64)
  .refine(value => [...value].every(char => '0123456789abcdef'.includes(char)));

export const credentialHelp = 'Credentials, in order: MADARCH_TOKEN, --token-file, then the saved profile (madarch auth login).';
