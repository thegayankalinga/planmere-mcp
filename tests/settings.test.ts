// FR-2.1, FR-2.4, FR-3.2, FR-3.4
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MCP_HOST,
  SettingsError,
  computeMcpKeyChecksum,
  getSettingsSecrets,
  isValidMcpKey,
  readSettings
} from '../src/settings.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryPath = join(repoRoot, 'dist', 'index.js');

function makeValidKey(randomPart = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd'): string {
  const payload = `pmk_${randomPart}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

describe('settings', () => {
  it('FR_2_1_accepts_valid_key_with_crc32_base62_checksum_and_default_host', () => {
    const validKey = makeValidKey();
    expect(validKey).toHaveLength(50);
    expect(isValidMcpKey(validKey)).toBe(true);

    const settings = readSettings({ PLANMERE_MCP_KEY: validKey });
    expect(settings.mcpKey).toBe(validKey);
    expect(settings.host).toBe(DEFAULT_MCP_HOST);
    expect(settings.cfAccess).toBeUndefined();
    expect(getSettingsSecrets(settings)).toEqual([validKey]);
  });

  it('FR_2_1_rejects_missing_key_bad_format_and_bad_checksum_without_leaking_key', () => {
    expect(() => readSettings({})).toThrow(SettingsError);
    expect(() => readSettings({ PLANMERE_MCP_KEY: '   ' })).toThrow('PLANMERE_MCP_KEY is not set');

    const validKey = makeValidKey();
    const lastChar = validKey.endsWith('0') ? '1' : '0';
    const badChecksum = `${validKey.slice(0, 49)}${lastChar}`;
    const badPrefix = `abc_${validKey.slice(4)}`;
    const badLength = validKey.slice(0, 48);
    const badChars = `pmk_${'!'.repeat(40)}000000`;

    for (const candidate of [badChecksum, badPrefix, badLength, badChars]) {
      expect(isValidMcpKey(candidate)).toBe(false);
      try {
        readSettings({ PLANMERE_MCP_KEY: candidate });
        expect.unreachable('Expected SettingsError');
      } catch (err) {
        expect(err).toBeInstanceOf(SettingsError);
        expect((err as Error).message).not.toContain(candidate);
      }
    }
  });

  it('FR_3_2_validates_https_host_and_allows_http_localhost_only_in_tests', () => {
    const validKey = makeValidKey();

    const httpsSettings = readSettings({
      PLANMERE_MCP_KEY: validKey,
      PLANMERE_MCP_HOST: 'https://dev.planmere.com/'
    });
    expect(httpsSettings.host).toBe('https://dev.planmere.com');

    expect(() =>
      readSettings({ PLANMERE_MCP_KEY: validKey, PLANMERE_MCP_HOST: 'http://app.planmere.com' })
    ).toThrow(SettingsError);

    expect(() =>
      readSettings({ PLANMERE_MCP_KEY: validKey, PLANMERE_MCP_HOST: 'http://localhost:5259' })
    ).toThrow(SettingsError);

    const localSettings = readSettings(
      { PLANMERE_MCP_KEY: validKey, PLANMERE_MCP_HOST: 'http://localhost:5259/' },
      { allowLocalhostHttp: true }
    );
    expect(localSettings.host).toBe('http://localhost:5259');

    expect(() =>
      readSettings(
        { PLANMERE_MCP_KEY: validKey, PLANMERE_MCP_HOST: 'http://example.com' },
        { allowLocalhostHttp: true }
      )
    ).toThrow(SettingsError);
  });

  it('FR_2_4_includes_cf_access_credentials_only_when_both_env_vars_are_set', () => {
    const validKey = makeValidKey();

    const idOnly = readSettings({
      PLANMERE_MCP_KEY: validKey,
      PLANMERE_CF_ACCESS_CLIENT_ID: 'client-id-1'
    });
    expect(idOnly.cfAccess).toBeUndefined();

    const secretOnly = readSettings({
      PLANMERE_MCP_KEY: validKey,
      PLANMERE_CF_ACCESS_CLIENT_SECRET: 'client-secret-1'
    });
    expect(secretOnly.cfAccess).toBeUndefined();

    const both = readSettings({
      PLANMERE_MCP_KEY: validKey,
      PLANMERE_CF_ACCESS_CLIENT_ID: 'client-id-1',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: 'client-secret-1'
    });
    expect(both.cfAccess).toEqual({
      clientId: 'client-id-1',
      clientSecret: 'client-secret-1'
    });
    expect(getSettingsSecrets(both)).toEqual([validKey, 'client-secret-1']);
  });

  it('FR_3_4_cli_exits_1_for_missing_key_bad_checksum_and_http_host_without_printing_key', () => {
    const validKey = makeValidKey();
    const badChecksum = `${validKey.slice(0, 49)}${validKey.endsWith('0') ? '1' : '0'}`;

    const cases: Array<{ env: Record<string, string | undefined>; secret?: string }> = [
      { env: {} },
      { env: { PLANMERE_MCP_KEY: badChecksum }, secret: badChecksum },
      {
        env: { PLANMERE_MCP_KEY: validKey, PLANMERE_MCP_HOST: 'http://app.planmere.com' },
        secret: validKey
      }
    ];

    for (const testCase of cases) {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.PLANMERE_MCP_KEY;
      delete env.PLANMERE_MCP_HOST;
      delete env.PLANMERE_CF_ACCESS_CLIENT_ID;
      delete env.PLANMERE_CF_ACCESS_CLIENT_SECRET;
      Object.assign(env, testCase.env);

      const result = spawnSync(process.execPath, [entryPath], {
        env,
        encoding: 'utf8'
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.trim().length).toBeGreaterThan(0);
      if (testCase.secret) {
        expect(result.stderr).not.toContain(testCase.secret);
      }
    }
  });
});
