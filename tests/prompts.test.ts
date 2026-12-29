// FR-3.7.10
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpbManifestAny } from '@anthropic-ai/mcpb';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { McpOperationsResponse } from '../src/operations/list.js';
import { getManifestPrompts, PROMPT_CATALOG } from '../src/prompts/catalog.js';
import { computeMcpKeyChecksum } from '../src/settings.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryPath = join(repoRoot, 'dist', 'index.js');
const buildManifestScript = join(repoRoot, 'scripts', 'build-manifest.mjs');
const mcpbBin = join(repoRoot, 'node_modules', '.bin', 'mcpb');
const operationsFixture = JSON.parse(
  readFileSync(join(repoRoot, 'tests', 'fixtures', 'operations.json'), 'utf8')
) as McpOperationsResponse;

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

describe('M2.2 ready-made prompts', () => {
  const servers: HttpServer[] = [];
  const clients: Client[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      const client = clients.pop();
      if (client) {
        await client.close().catch(() => {});
      }
    }
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function startFakeServer(): Promise<string> {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(operationsFixture));
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected server address');
    }
    return `http://127.0.0.1:${addr.port}`;
  }

  async function connectStdioClient(host: string, key = makeValidKey()): Promise<Client> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryPath],
      env: {
        PATH: process.env.PATH ?? '',
        VITEST: 'true',
        PLANMERE_MCP_KEY: key,
        PLANMERE_MCP_HOST: host
      },
      stderr: 'pipe'
    });
    const client = new Client({ name: 'planmere-prompts-test', version: '0.1.0' });
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  it('FR_3_7_10_catalog_texts_say_only_read_and_match_both_manifest_variants', () => {
    expect(PROMPT_CATALOG).toHaveLength(4);
    const readOnlyPrompts = new Set([
      'whats_due_this_week',
      'weekly_status',
      'what_changed_since_yesterday'
    ]);
    for (const prompt of PROMPT_CATALOG) {
      if (readOnlyPrompts.has(prompt.name)) {
        expect(prompt.text).toContain('Only read');
      } else {
        expect(prompt.text).toContain('planmere connect');
        expect(prompt.text).toContain('planmere allow');
      }
      expect(prompt.description).toBe(prompt.title);
    }

    const expectedManifestPrompts = getManifestPrompts();
    expect(expectedManifestPrompts).toEqual(
      PROMPT_CATALOG.map((p) => ({
        name: p.name,
        description: p.description,
        ...(p.arguments.length > 0 ? { arguments: p.arguments.map((a) => a.name) } : {}),
        text: p.text
      }))
    );

    const prodManifest = JSON.parse(
      readFileSync(join(repoRoot, 'manifest.json'), 'utf8')
    ) as McpbManifestAny & { prompts_generated?: boolean };
    expect(prodManifest.prompts).toEqual(expectedManifestPrompts);
    expect(prodManifest.prompts_generated).toBe(false);

    const workDir = mkdtempSync(join(tmpdir(), 'planmere-prompts-dev-'));
    tempDirs.push(workDir);
    const devOut = join(workDir, 'manifest-dev.json');
    const build = spawnSync(
      process.execPath,
      [buildManifestScript, '--variant', 'dev', '--dist', join(repoRoot, 'dist'), '--out', devOut],
      { cwd: repoRoot, encoding: 'utf8' }
    );
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);

    copyFileSync(join(repoRoot, 'icon.png'), join(workDir, 'icon.png'));
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    copyFileSync(join(repoRoot, 'assets', 'icon-128.png'), join(workDir, 'assets', 'icon-128.png'));
    const validate = spawnSync(mcpbBin, ['validate', devOut], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
    expect(validate.status, `${validate.stdout}\n${validate.stderr}`).toBe(0);

    const devManifest = JSON.parse(readFileSync(devOut, 'utf8')) as McpbManifestAny & {
      prompts_generated?: boolean;
    };
    expect(devManifest.prompts).toEqual(expectedManifestPrompts);
    expect(devManifest.prompts_generated).toBe(false);
  });

  it('FR_3_7_10_e2e_stdio_prompts_list_get_and_error_handling', async () => {
    const host = await startFakeServer();
    const client = await connectStdioClient(host);

    const listed = await client.listPrompts();
    expect(listed.prompts).toEqual([
      {
        name: 'whats_due_this_week',
        title: "What's due this week",
        description: "What's due this week"
      },
      {
        name: 'weekly_status',
        title: 'Weekly status for a project',
        description: 'Weekly status for a project',
        arguments: [{ name: 'project', description: 'Project code or name', required: true }]
      },
      {
        name: 'what_changed_since_yesterday',
        title: 'What changed since yesterday',
        description: 'What changed since yesterday'
      },
      {
        name: 'set_up_planmere_helper',
        title: 'Set up Planmere Helper',
        description: 'Set up Planmere Helper'
      }
    ]);

    const weekly = await client.getPrompt({
      name: 'weekly_status',
      arguments: { project: 'Website' }
    });
    expect(weekly.description).toBe('Weekly status for a project');
    expect(weekly.messages).toHaveLength(1);
    const weeklyContent = weekly.messages[0]?.content;
    expect(weekly.messages[0]?.role).toBe('user');
    expect(weeklyContent?.type).toBe('text');
    if (weeklyContent?.type === 'text') {
      expect(weeklyContent.text).toContain('"Website"');
      expect(weeklyContent.text).not.toContain('${');
      expect(weeklyContent.text).toContain('Only read');
    }

    await expect(client.getPrompt({ name: 'weekly_status' })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof McpError &&
        err.code === ErrorCode.InvalidParams &&
        err.message.includes('project')
    );

    await expect(
      client.getPrompt({ name: 'weekly_status', arguments: { project: '   ' } })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof McpError &&
        err.code === ErrorCode.InvalidParams &&
        err.message.includes('project')
    );

    await expect(client.getPrompt({ name: 'nonexistent_prompt' })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof McpError &&
        err.code === ErrorCode.InvalidParams &&
        err.message.includes('nonexistent_prompt')
    );

    for (const name of ['whats_due_this_week', 'what_changed_since_yesterday'] as const) {
      const expected = PROMPT_CATALOG.find((p) => p.name === name);
      const res = await client.getPrompt({ name });
      expect(res.messages).toHaveLength(1);
      expect(res.messages[0]).toEqual({
        role: 'user',
        content: { type: 'text', text: expected?.text }
      });
    }
  });

  it('FR_3_7_10_e2e_stdio_prompts_calls_emit_only_jsonrpc_on_stdout', async () => {
    const key = makeValidKey();
    const host = await startFakeServer();

    const child = spawn(process.execPath, [entryPath], {
      env: {
        PATH: process.env.PATH ?? '',
        VITEST: 'true',
        PLANMERE_MCP_KEY: key,
        PLANMERE_MCP_HOST: host
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const stdoutLines: string[] = [];
    let buffer = '';
    const responses = new Map<number, Record<string, unknown>>();
    const waiters = new Map<number, (msg: Record<string, unknown>) => void>();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) {
          stdoutLines.push(line);
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.id === 'number') {
            responses.set(parsed.id, parsed);
            const waiter = waiters.get(parsed.id);
            if (waiter) {
              waiters.delete(parsed.id);
              waiter(parsed);
            }
          }
        }
        idx = buffer.indexOf('\n');
      }
    });

    const sendAndWait = (msg: { id: number; method: string; params?: unknown }) =>
      new Promise<Record<string, unknown>>((resolveMsg, rejectMsg) => {
        const existing = responses.get(msg.id);
        if (existing) {
          resolveMsg(existing);
          return;
        }
        const timer = setTimeout(
          () => rejectMsg(new Error(`Timeout waiting for id ${msg.id}`)),
          5000
        );
        waiters.set(msg.id, (reply) => {
          clearTimeout(timer);
          resolveMsg(reply);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
      });

    try {
      await sendAndWait({
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'prompts-stdout-check', version: '0.1.0' }
        }
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
      );
      await sendAndWait({ id: 2, method: 'prompts/list', params: {} });
      await sendAndWait({
        id: 3,
        method: 'prompts/get',
        params: { name: 'weekly_status', arguments: { project: 'Website' } }
      });
      await sendAndWait({
        id: 4,
        method: 'prompts/get',
        params: { name: 'whats_due_this_week' }
      });
    } finally {
      child.stdin.end();
      await new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
    }

    expect(stdoutLines.length).toBeGreaterThanOrEqual(4);
    for (const line of stdoutLines) {
      expect(line).not.toContain(key);
      const parsed = JSON.parse(line) as { jsonrpc?: unknown };
      expect(parsed.jsonrpc).toBe('2.0');
    }
  });
});
