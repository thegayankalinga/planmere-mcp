// FR-2.1, FR-2.4, FR-3.2, FR-3.4
import { timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';

export const DEFAULT_MCP_HOST = 'https://app.planmere.com';

const KEY_PREFIX = 'pmk_';
const KEY_RANDOM_LENGTH = 40;
const KEY_CHECKSUM_LENGTH = 6;
const KEY_PAYLOAD_LENGTH = KEY_PREFIX.length + KEY_RANDOM_LENGTH;
const KEY_TOTAL_LENGTH = KEY_PAYLOAD_LENGTH + KEY_CHECKSUM_LENGTH;
const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE62_CHAR_PATTERN = /^[0-9A-Za-z]+$/;

export interface CfAccessCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface Settings {
  readonly mcpKey: string;
  readonly host: string;
  readonly cfAccess?: CfAccessCredentials;
}

export interface ReadSettingsOptions {
  readonly allowLocalhostHttp?: boolean;
}

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsError';
  }
}

export function computeMcpKeyChecksum(payload: string): string {
  let remaining = crc32(Buffer.from(payload, 'ascii')) >>> 0;
  const chars = new Array<string>(KEY_CHECKSUM_LENGTH);
  for (let i = KEY_CHECKSUM_LENGTH - 1; i >= 0; i -= 1) {
    chars[i] = BASE62_ALPHABET.charAt(remaining % 62);
    remaining = Math.floor(remaining / 62);
  }
  return chars.join('');
}

export function isValidMcpKey(value: string): boolean {
  if (value.length !== KEY_TOTAL_LENGTH || !value.startsWith(KEY_PREFIX)) {
    return false;
  }

  const body = value.slice(KEY_PREFIX.length);
  if (!BASE62_CHAR_PATTERN.test(body)) {
    return false;
  }

  const payload = value.slice(0, KEY_PAYLOAD_LENGTH);
  const actualChecksum = value.slice(KEY_PAYLOAD_LENGTH);
  const expectedChecksum = computeMcpKeyChecksum(payload);

  return timingSafeEqual(
    Buffer.from(expectedChecksum, 'ascii'),
    Buffer.from(actualChecksum, 'ascii')
  );
}

function parseHost(rawHost: string | undefined, allowLocalhostHttp: boolean): string {
  const trimmed = rawHost?.trim();
  if (!trimmed) {
    return DEFAULT_MCP_HOST;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SettingsError('PLANMERE_MCP_HOST must be a valid https:// URL.');
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SettingsError('PLANMERE_MCP_HOST must be a plain https:// host origin.');
  }

  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new SettingsError('PLANMERE_MCP_HOST must not include a path.');
  }

  const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol === 'https:') {
    return parsed.origin;
  }
  if (allowLocalhostHttp && parsed.protocol === 'http:' && isLocalhost) {
    return parsed.origin;
  }

  throw new SettingsError('PLANMERE_MCP_HOST must use https://.');
}

export function readSettings(
  env: Readonly<Record<string, string | undefined>>,
  options: ReadSettingsOptions = {}
): Settings {
  const key = env.PLANMERE_MCP_KEY?.trim();
  if (!key) {
    throw new SettingsError('PLANMERE_MCP_KEY is not set');
  }
  if (!isValidMcpKey(key)) {
    throw new SettingsError(
      'PLANMERE_MCP_KEY is invalid. Make a new key in Planmere Settings > MCP.'
    );
  }

  const host = parseHost(env.PLANMERE_MCP_HOST, options.allowLocalhostHttp === true);
  const clientId = env.PLANMERE_CF_ACCESS_CLIENT_ID?.trim();
  const clientSecret = env.PLANMERE_CF_ACCESS_CLIENT_SECRET?.trim();

  if (clientId && clientSecret) {
    return { mcpKey: key, host, cfAccess: { clientId, clientSecret } };
  }

  return { mcpKey: key, host };
}

export function getSettingsSecrets(settings: Settings): string[] {
  const secrets = [settings.mcpKey];
  if (settings.cfAccess) {
    secrets.push(settings.cfAccess.clientSecret);
  }
  return secrets;
}

const requireFromHere = createRequire(import.meta.url);
let cachedPackageVersion: string | undefined;

export function readPackageVersion(): string {
  if (cachedPackageVersion !== undefined) {
    return cachedPackageVersion;
  }
  const pkg = requireFromHere('../package.json') as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version.trim().length === 0) {
    throw new Error('Package version missing in package.json');
  }
  cachedPackageVersion = pkg.version.trim();
  return cachedPackageVersion;
}
