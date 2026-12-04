// FR-3.4, FR-4.5, MC-AC20
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { McpOperationsResponse } from '../src/operations/list.js';
import { computeMcpKeyChecksum } from '../src/settings.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryPath = join(repoRoot, 'dist', 'index.js');
const operationsFixture = JSON.parse(
  readFileSync(join(repoRoot, 'tests', 'fixtures', 'operations.json'), 'utf8')
) as McpOperationsResponse;

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function getFirstText(result: unknown): string {
  const record = result as { content?: unknown };
  const items = Array.isArray(record.content) ? record.content : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  return first?.type === 'text' && typeof first.text === 'string' ? first.text : '';
}

describe('E2E stdio startup errors and stdout purity', () => {
  const servers: HttpServer[] = [];
  const clients: Client[] = [];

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
  });

  async function startFakeServer(
    handler: (url: string) => { status: number; body: unknown; contentType?: string }
  ): Promise<string> {
    const server = createServer((req, res) => {
      const reply = handler(req.url ?? '');
      res.writeHead(reply.status, {
        'content-type': reply.contentType ?? 'application/json'
      });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected server address');
    }
    return `http://127.0.0.1:${addr.port}`;
  }

  it('MC_AC20_e2e_stdio_401_list_load_starts_and_tools_answer_with_401_text', async () => {
    const host = await startFakeServer(() => ({
      status: 401,
      contentType: 'application/problem+json',
      body: {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'unauthorized',
        detail: 'Invalid MCP key.'
      }
    }));

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryPath],
      env: {
        PATH: process.env.PATH ?? '',
        VITEST: 'true',
        PLANMERE_MCP_KEY: makeValidKey(),
        PLANMERE_MCP_HOST: host
      },
      stderr: 'pipe'
    });
    const client = new Client({ name: 'planmere-401-test', version: '0.1.0' });
    await client.connect(transport);
    clients.push(client);

    const expected =
      'The Planmere MCP key is invalid, expired or revoked. Make a new key in Planmere Settings > MCP.';

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      'find_operations',
      'describe_operation',
      'run_operation'
    ]);

    for (const call of [
      { name: 'find_operations', arguments: { words: 'me' } },
      { name: 'describe_operation', arguments: { operationId: 'getCurrentUser' } },
      { name: 'run_operation', arguments: { operationId: 'getCurrentUser' } }
    ]) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toBe(expected);
    }
  });

  it('FR_3_4_e2e_stdio_stdout_contains_only_jsonrpc_protocol_messages', async () => {
    const key = makeValidKey();
    const host = await startFakeServer((url) =>
      url === '/mcp/v1/operations'
        ? { status: 200, body: operationsFixture }
        : { status: 200, body: { id: 'user-1', name: 'Gayan' } }
    );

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
        const timer = setTimeout(() => rejectMsg(new Error(`Timeout waiting for id ${msg.id}`)), 5000);
        waiters.set(msg.id, (reply) => {
          clearTimeout(timer);
          resolveMsg(reply);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
      });

    try {
      const initReply = await sendAndWait({
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'stdout-check', version: '0.1.0' }
        }
      });
      expect(initReply.jsonrpc).toBe('2.0');
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

      await sendAndWait({ id: 2, method: 'tools/list', params: {} });
      await sendAndWait({
        id: 3,
        method: 'tools/call',
        params: { name: 'get_me', arguments: {} }
      });
    } finally {
      child.stdin.end();
      await new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
    }

    expect(stdoutLines.length).toBeGreaterThanOrEqual(3);
    for (const line of stdoutLines) {
      expect(line).not.toContain(key);
      const parsed = JSON.parse(line) as { jsonrpc?: unknown };
      expect(parsed.jsonrpc).toBe('2.0');
    }
  });
});
