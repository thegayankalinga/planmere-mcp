// RG03, RU-AC19
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { hasPlanmereCommand, PLANMERE_HELPER_INSTRUCTION } from '../src/helper-command.js';
import { createPlanmereServer, TEXT_IS_DATA_INSTRUCTION } from '../src/index.js';
import { findPromptEntry, PROMPT_CATALOG } from '../src/prompts/catalog.js';
import { computeMcpKeyChecksum } from '../src/settings.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const syncGuideScript = join(repoRoot, 'scripts', 'sync-runner-guide.mjs');

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

describe('RG03 Planmere Helper instruction and prompt', () => {
  const tempDirs: string[] = [];
  const clients: Client[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      const client = clients.pop();
      if (client) {
        await client.close().catch(() => {});
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function connectInMemory(hasCommand: boolean): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const runtime = createPlanmereServer({
      settings: {
        mcpKey: makeValidKey(),
        host: 'https://app.planmere.com'
      },
      hasPlanmereCommand: hasCommand
    });
    await runtime.server.connect(serverTransport);
    const client = new Client({ name: 'rg03-test-client', version: '0.1.0' });
    await client.connect(clientTransport);
    clients.push(client);
    return client;
  }

  it('RG03_server_instructions_present_when_planmere_command_exists', async () => {
    const client = await connectInMemory(true);
    expect(client.getInstructions()).toBe(
      `${TEXT_IS_DATA_INSTRUCTION} To build with agents on this computer, run \`planmere guide\`.`
    );
    expect(PLANMERE_HELPER_INSTRUCTION).toBe(
      'To build with agents on this computer, run `planmere guide`.'
    );
  });

  it('RG03_server_instructions_absent_when_planmere_command_missing', async () => {
    const client = await connectInMemory(false);
    expect(client.getInstructions()).toBe(TEXT_IS_DATA_INSTRUCTION);
    expect(client.getInstructions()).not.toContain(PLANMERE_HELPER_INSTRUCTION);
  });

  it('RG03_hasPlanmereCommand_finds_executable_in_PATH_or_fallback_and_ignores_non_executable', () => {
    const emptyDir = makeTempDir('rg03-empty-');
    expect(
      hasPlanmereCommand({
        env: { PATH: emptyDir, HOME: emptyDir },
        fallbackDirs: [],
        platform: 'darwin'
      })
    ).toBe(false);

    const nonExecDir = makeTempDir('rg03-nonexec-');
    writeFileSync(join(nonExecDir, 'planmere'), '#!/bin/sh\n', 'utf8');
    chmodSync(join(nonExecDir, 'planmere'), 0o644);
    expect(
      hasPlanmereCommand({
        env: { PATH: nonExecDir, HOME: emptyDir },
        fallbackDirs: [],
        platform: 'darwin'
      })
    ).toBe(false);

    const dirNamedPlanmere = makeTempDir('rg03-dir-');
    mkdirSync(join(dirNamedPlanmere, 'planmere'));
    expect(
      hasPlanmereCommand({
        env: { PATH: dirNamedPlanmere, HOME: emptyDir },
        fallbackDirs: [],
        platform: 'darwin'
      })
    ).toBe(false);

    const execDir = makeTempDir('rg03-exec-');
    const binPath = join(execDir, 'planmere');
    writeFileSync(binPath, '#!/bin/sh\nexit 0\n', 'utf8');
    chmodSync(binPath, 0o755);
    expect(
      hasPlanmereCommand({
        env: { PATH: execDir, HOME: emptyDir },
        fallbackDirs: [],
        platform: 'darwin'
      })
    ).toBe(true);

    expect(
      hasPlanmereCommand({
        env: { PATH: emptyDir, HOME: emptyDir },
        fallbackDirs: [execDir],
        platform: 'darwin'
      })
    ).toBe(true);
  });

  it('RG03_prompt_set_up_planmere_helper_matches_guide_ai_apps_part', async () => {
    const entry = findPromptEntry('set_up_planmere_helper');
    expect(entry).toBeDefined();
    expect(entry?.title).toBe('Set up Planmere Helper');
    expect(entry?.description).toBe('Set up Planmere Helper');
    expect(entry?.arguments).toEqual([]);
    expect(entry?.text).toContain('planmere connect');
    expect(entry?.text).toContain('planmere allow');

    const guidePath = resolve(repoRoot, '../planmere-runner/guide/runner.json');
    const guide = JSON.parse(readFileSync(guidePath, 'utf8')) as {
      parts: Array<{ id: string; title: string; body: string }>;
    };
    const aiAppsPart = guide.parts.find((p) => p.id === 'ai-apps');
    expect(aiAppsPart?.title).toBe('With an AI app');
    expect(entry?.text).toBe(aiAppsPart?.body);

    const client = await connectInMemory(true);
    const listed = await client.listPrompts();
    const listedEntry = listed.prompts.find((p) => p.name === 'set_up_planmere_helper');
    expect(listedEntry).toEqual({
      name: 'set_up_planmere_helper',
      title: 'Set up Planmere Helper',
      description: 'Set up Planmere Helper'
    });
    expect(listedEntry?.arguments).toBeUndefined();

    const fetched = await client.getPrompt({ name: 'set_up_planmere_helper' });
    expect(fetched.messages).toEqual([
      {
        role: 'user',
        content: {
          type: 'text',
          text: aiAppsPart?.body
        }
      }
    ]);
    expect(PROMPT_CATALOG.some((p) => p.name === 'set_up_planmere_helper')).toBe(true);
  });

  it('RU_AC19_runner_guide_copy_matches_source_and_detects_stale_copy', () => {
    const live = spawnSync(process.execPath, [syncGuideScript], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
    expect(live.status, `${live.stdout}\n${live.stderr}`).toBe(0);

    const fakeRoot = makeTempDir('rg03-guide-repo-');
    const fakeRunner = makeTempDir('rg03-guide-src-');
    mkdirSync(join(fakeRunner, 'guide'), { recursive: true });
    writeFileSync(
      join(fakeRunner, 'guide', 'runner.json'),
      JSON.stringify({
        version: 1,
        parts: [{ id: 'ai-apps', title: 'With an AI app', body: '## With an AI app\n\nVersion 1.' }]
      }),
      'utf8'
    );

    const synced = spawnSync(
      process.execPath,
      [syncGuideScript, '--write', '--repo', fakeRoot, '--runner', fakeRunner],
      { cwd: repoRoot, encoding: 'utf8' }
    );
    expect(synced.status, `${synced.stdout}\n${synced.stderr}`).toBe(0);

    const fresh = spawnSync(
      process.execPath,
      [syncGuideScript, '--repo', fakeRoot, '--runner', fakeRunner],
      { cwd: repoRoot, env: { ...process.env, CI: '' }, encoding: 'utf8' }
    );
    expect(fresh.status, `${fresh.stdout}\n${fresh.stderr}`).toBe(0);

    writeFileSync(
      join(fakeRunner, 'guide', 'runner.json'),
      JSON.stringify({
        version: 1,
        parts: [{ id: 'ai-apps', title: 'With an AI app', body: '## With an AI app\n\nVersion 2.' }]
      }),
      'utf8'
    );
    const stale = spawnSync(
      process.execPath,
      [syncGuideScript, '--repo', fakeRoot, '--runner', fakeRunner],
      { cwd: repoRoot, env: { ...process.env, CI: '' }, encoding: 'utf8' }
    );
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain('../planmere-runner/guide/runner.json');
  });
});
