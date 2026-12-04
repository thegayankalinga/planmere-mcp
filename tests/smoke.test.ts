import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryPath = join(repoRoot, 'dist', 'index.js');

describe('M1.0 smoke test', () => {
  it('FR_3_4_exits_1_with_message_on_stderr_and_empty_stdout_when_key_is_not_set', () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PLANMERE_MCP_KEY;

    const result = spawnSync(process.execPath, [entryPath], {
      env,
      encoding: 'utf8'
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLANMERE_MCP_KEY is not set');
    expect(result.stdout).toBe('');
  });
});
