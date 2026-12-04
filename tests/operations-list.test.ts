// FR-4.1, MC-AC20
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OPERATIONS_CACHE_TTL_MS,
  OperationListCache,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function makeOperationsPayload(version: string, toolName: string): McpOperationsResponse {
  return {
    contractVersion: version,
    items: [
      {
        operationId: 'getCurrentUser',
        method: 'GET',
        path: '/v1/me',
        summary: 'Get current user',
        tags: ['me'],
        access: 'read',
        destructive: false,
        tool: toolName,
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        }
      }
    ]
  };
}

describe('operations list cache', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }
  });

  async function startServer(
    handler: (callCount: number) => { status: number; body: unknown }
  ): Promise<{ host: string; getCalls: () => number }> {
    let calls = 0;
    const server = createServer((_req, res) => {
      calls += 1;
      const reply = handler(calls);
      res.writeHead(reply.status, {
        'content-type': reply.status >= 400 ? 'application/problem+json' : 'application/json'
      });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected address');
    }
    return { host: `http://127.0.0.1:${addr.port}`, getCalls: () => calls };
  }

  it('FR_4_1_caches_list_and_reloads_after_10_minutes_with_fake_clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));

    const { host, getCalls } = await startServer((call) => ({
      status: 200,
      body: makeOperationsPayload(call === 1 ? '0.39.0' : '0.40.0', call === 1 ? 'get_me' : 'get_user')
    }));

    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const cache = new OperationListCache(client);

    const first = await cache.load();
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.data.contractVersion).toBe('0.39.0');
      expect(first.fromCache).toBe(false);
    }
    expect(getCalls()).toBe(1);

    vi.setSystemTime(Date.now() + OPERATIONS_CACHE_TTL_MS - 1);
    const cached = await cache.getOrReload();
    expect(cached.ok).toBe(true);
    if (cached.ok) {
      expect(cached.fromCache).toBe(true);
      expect(cached.changed).toBe(false);
      expect(cached.data.contractVersion).toBe('0.39.0');
    }
    expect(getCalls()).toBe(1);

    vi.setSystemTime(Date.now() + 1);
    const reloaded = await cache.getOrReload();
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(reloaded.fromCache).toBe(false);
      expect(reloaded.changed).toBe(true);
      expect(reloaded.data.contractVersion).toBe('0.40.0');
    }
    expect(getCalls()).toBe(2);
  });

  it('MC_AC20_records_error_text_without_throwing_when_initial_load_fails', async () => {
    const { host } = await startServer(() => ({
      status: 401,
      body: {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'unauthorized',
        detail: 'Invalid key.'
      }
    }));

    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const cache = new OperationListCache(client);

    const result = await cache.load();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(
        'The Planmere MCP key is invalid, expired or revoked. Make a new key in Planmere Settings > MCP.'
      );
    }
    expect(cache.getLastError()).toBe(
      'The Planmere MCP key is invalid, expired or revoked. Make a new key in Planmere Settings > MCP.'
    );
    expect(cache.getCached()).toBeUndefined();
  });
});
