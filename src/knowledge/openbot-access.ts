import { createHash, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { homeFromEnv, type DraftEnv } from '../product/home.js';
import { readInstallationSecretFile, readInstallationSettings, updateInstallationSettings, writeInstallationSecretFile } from './settings.js';
import { openBotScope } from '../graph/openbot-scope.js';

const prefix = 'madarch-openbot-';
const secretLength = 43;

interface OpenBotActors {
  readonly authorUid: string;
  readonly initiatorUid: string;
}

interface Grant extends OpenBotActors {
  readonly productId: string;
  readonly kinds: readonly string[];
  readonly issuedAt: string;
  readonly revokedAt?: string;
}

function grants(raw: Record<string, unknown>): Record<string, Grant> {
  const value = raw['openBotKeys'];
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Installation settings contain an invalid OpenBot key registry.');
  }
  return value as Record<string, Grant>;
}

function ownerName(raw: Record<string, unknown>): string | undefined {
  const value = raw['ownerName'];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function keyPath(env: DraftEnv): string {
  return resolve(env.MADARCH_OPENBOT_KEY_FILE?.trim() ||
    join(env.XDG_CONFIG_HOME?.trim() || join(homeFromEnv(env), '.config'), 'madarch', 'openbot.key'));
}

function fingerprint(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function presentedKey(authorization: string | null): string | undefined {
  const [scheme, token, extra] = authorization?.split(' ') ?? [];
  return scheme?.toLowerCase() === 'bearer' && extra === undefined && token?.startsWith(prefix) ? token : undefined;
}

export function isOpenBotAuthorization(authorization: string | null): boolean {
  return presentedKey(authorization) !== undefined;
}

export function authenticateOpenBot(env: DraftEnv, authorization: string | null): (Grant & { ownerName: string }) | undefined {
  const secret = presentedKey(authorization);
  if (secret === undefined || secret.length !== prefix.length + secretLength) return undefined;
  const raw = readInstallationSettings(env);
  const name = ownerName(raw);
  const registry = grants(raw);
  const id = fingerprint(secret);
  const grant = Object.hasOwn(registry, id) ? registry[id] : undefined;
  if (name === undefined || grant?.revokedAt !== undefined || typeof grant?.productId !== 'string' ||
      typeof grant.authorUid !== 'string' || typeof grant.initiatorUid !== 'string' ||
      !Array.isArray(grant.kinds)) return undefined;
  return { ...grant, ownerName: name };
}

export function configureOpenBotOwner(env: DraftEnv, configuredName?: string): string {
  return updateInstallationSettings(env, (raw, save) => {
    const name = checkedOwnerName(raw, configuredName);
    if (ownerName(raw) === undefined) {
      raw['ownerName'] = name;
      save();
    }
    return name;
  });
}

function checkedOwnerName(raw: Record<string, unknown>, configuredName: string | undefined): string {
  const heldName = ownerName(raw);
  const name = configuredName?.trim() || heldName;
  if (name === undefined || name.includes('\0')) throw new Error('Configure the installation owner with --owner-name when issuing the first key.');
  if (heldName !== undefined && heldName !== name) throw new Error('The installation already has a different owner name.');
  return name;
}

export function issueOpenBotKey(env: DraftEnv, productId: string, actors: OpenBotActors, configuredName: string): { path: string; fingerprint: string } {
  return updateInstallationSettings(env, (raw, save) => {
    if (ownerName(raw) !== configuredName) throw new Error('The configured installation owner changed. Retry key issuance.');
    const registry = grants(raw);
    const path = keyPath(env);
    const secret = prefix + randomBytes(32).toString('base64url');
    const id = fingerprint(secret);
    writeInstallationSecretFile(path, secret + '\n', () => {
      const kinds = [openBotScope.scenario, openBotScope.step];
      raw['openBotKeys'] = { ...registry, [id]: { ...actors, productId, kinds, issuedAt: new Date().toISOString() } };
      save();
    });
    return { path, fingerprint: id };
  });
}

export function revokeOpenBotKey(env: DraftEnv, id: string): { fingerprint: string; revoked: true } {
  return updateInstallationSettings(env, (raw, save) => {
    const registry = grants(raw);
    const grant = Object.hasOwn(registry, id) ? registry[id] : undefined;
    if (grant === undefined) throw new Error('There is no OpenBot key with that fingerprint.');
    if (grant.revokedAt === undefined) {
      raw['openBotKeys'] = { ...registry, [id]: { ...grant, revokedAt: new Date().toISOString() } };
      save();
    }
    return { fingerprint: id, revoked: true };
  });
}

export function readOpenBotKey(env: DraftEnv): string | undefined {
  const path = keyPath(env);
  const token = readInstallationSecretFile(path, prefix.length + secretLength + 1)?.trimEnd();
  if (token === undefined) return undefined;
  const suffix = token.slice(prefix.length);
  if (!token.startsWith(prefix) || suffix.length !== secretLength ||
      Buffer.from(suffix, 'base64url').toString('base64url') !== suffix) {
    throw new Error(`The OpenBot key file at ${path} is invalid.`);
  }
  return token;
}
