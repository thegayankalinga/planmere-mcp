// FR-2.1, FR-2.4, FR-3.3, FR-3.4, MC-AC20
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { McpHttpError } from '../src/http/errors.js';
import { computeMcpKeyChecksum, readSettings, type Settings } from '../src/settings.js';

function makeValidKey(randomPart = 'ABCDEFGH0123456789abcdefgh0123456789ABCD'): string {
  const payload = `pmk_${randomPart}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function startFakeServer(handler: Handler): Promise<{ server: Server; host: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Unexpected server address');
  }
  return { server, host: `http://127.0.0.1:${address.port}` };
}

function sendProblem(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): void {
  res.writeHead(status, { 'content-type': 'application/problem+json', ...extraHeaders });
  res.end(JSON.stringify(body));
}

describe('HTTP client', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }
  });

  function makeSettings(host: string, extra?: Record<string, string>): Settings {
    return readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host, ...extra },
      { allowLocalhostHttp: true }
    );
  }

  it('FR_3_3_sends_x_client_bearer_and_accept_headers_on_every_call', async () => {
    const seen: Array<{ url: string | undefined; headers: IncomingMessage['headers'] }> = [];
    const { server, host } = await startFakeServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    servers.push(server);

    const settings = makeSettings(host);
    const client = new McpHttpClient(settings);

    const res1 = await client.request<{ ok: boolean }>({ method: 'GET', path: '/operations' });
    const res2 = await client.request<{ ok: boolean }>({
      method: 'GET',
      path: '/v1/me',
      query: { include: 'roles' }
    });

    expect(res1.data).toEqual({ ok: true });
    expect(res2.data).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.url).toBe('/mcp/v1/operations');
    expect(seen[1]?.url).toBe('/mcp/v1/me?include=roles');
    const { version: pkgVersion } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    ) as { version: string };
    for (const call of seen) {
      expect(call.headers['x-client']).toBe(`mcp ${pkgVersion}`);
      expect(call.headers.authorization).toBe(`Bearer ${settings.mcpKey}`);
      expect(call.headers.accept).toBe('application/json');
    }
  });

  it('FR_2_4_sends_cf_access_headers_only_when_both_settings_are_set', async () => {
    const seenHeaders: Array<IncomingMessage['headers']> = [];
    const { server, host } = await startFakeServer((req, res) => {
      seenHeaders.push(req.headers);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    servers.push(server);

    const clients = [
      new McpHttpClient(makeSettings(host)),
      new McpHttpClient(makeSettings(host, { PLANMERE_CF_ACCESS_CLIENT_ID: 'only-id' })),
      new McpHttpClient(makeSettings(host, { PLANMERE_CF_ACCESS_CLIENT_SECRET: 'only-secret' })),
      new McpHttpClient(
        makeSettings(host, {
          PLANMERE_CF_ACCESS_CLIENT_ID: 'cf-id-123',
          PLANMERE_CF_ACCESS_CLIENT_SECRET: 'cf-secret-456'
        })
      )
    ];

    for (const client of clients) {
      await client.request({ method: 'GET', path: '/operations' });
    }

    for (const headers of seenHeaders.slice(0, 3)) {
      expect(headers['cf-access-client-id']).toBeUndefined();
      expect(headers['cf-access-client-secret']).toBeUndefined();
    }
    expect(seenHeaders[3]?.['cf-access-client-id']).toBe('cf-id-123');
    expect(seenHeaders[3]?.['cf-access-client-secret']).toBe('cf-secret-456');
  });

  it('MC_AC20_never_retries_429_and_includes_retry_after_in_message', async () => {
    let calls = 0;
    const { server, host } = await startFakeServer((_req, res) => {
      calls += 1;
      sendProblem(
        res,
        429,
        {
          type: 'about:blank',
          title: 'Too Many Requests',
          status: 429,
          code: calls === 1 ? 'rate_limit_exceeded' : 'mcp_key_paused',
          detail: 'Rate limit exceeded.'
        },
        { 'Retry-After': '3' }
      );
    });
    servers.push(server);

    const sleep = vi.fn(async () => {});
    const client = new McpHttpClient(makeSettings(host), { sleep });

    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 429,
      code: 'rate_limit_exceeded',
      message: '429 rate_limit_exceeded: Too Many Requests - Rate limit exceeded. - try again in 3 s'
    });
    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 429,
      code: 'mcp_key_paused',
      message: '429 mcp_key_paused: Too Many Requests - Rate limit exceeded. - try again in 3 s'
    });
    expect(calls).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('MC_AC20_retries_503_once_when_retry_after_at_most_5_s_and_not_when_10_s', async () => {
    let calls = 0;
    let mode: 'recover' | 'always5' | 'slow10' = 'recover';
    const { server, host } = await startFakeServer((_req, res) => {
      calls += 1;
      if (mode === 'recover' && calls === 2) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      sendProblem(
        res,
        503,
        {
          type: 'about:blank',
          title: 'Service Unavailable',
          status: 503,
          code: 'mcp_server_busy',
          detail: 'Server busy.'
        },
        { 'Retry-After': mode === 'slow10' ? '10' : mode === 'always5' ? '5' : '2' }
      );
    });
    servers.push(server);

    const sleep = vi.fn(async () => {});
    const client = new McpHttpClient(makeSettings(host), { sleep });

    const okRes = await client.request<{ ok: boolean }>({ method: 'GET', path: '/operations' });
    expect(okRes.data).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledWith(2000);

    calls = 0;
    mode = 'always5';
    sleep.mockClear();
    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 503,
      message: '503 mcp_server_busy: Service Unavailable - Server busy. - try again in 5 s'
    });
    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);

    calls = 0;
    mode = 'slow10';
    sleep.mockClear();
    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 503,
      message: '503 mcp_server_busy: Service Unavailable - Server busy. - try again in 10 s'
    });
    expect(calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('FR_3_4_redacts_secrets_from_error_details_and_enforces_timeout', async () => {
    const cfSecret = 'top-secret-cf-token';
    let mode: 'leak' | 'hang' = 'leak';
    const { server, host } = await startFakeServer((_req, res) => {
      if (mode === 'leak') {
        sendProblem(res, 500, {
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          detail: `Echoed ${makeValidKey()} and ${cfSecret}`
        });
        return;
      }
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end('{}');
        }
      }, 500);
    });
    servers.push(server);

    const settings = makeSettings(host, {
      PLANMERE_CF_ACCESS_CLIENT_ID: 'cf-id',
      PLANMERE_CF_ACCESS_CLIENT_SECRET: cfSecret
    });
    const client = new McpHttpClient(settings, { timeoutMs: 80 });

    try {
      await client.request({ method: 'GET', path: '/operations' });
      expect.unreachable('Expected McpHttpError');
    } catch (err) {
      expect(err).toBeInstanceOf(McpHttpError);
      expect((err as Error).message).not.toContain(settings.mcpKey);
      expect((err as Error).message).not.toContain(cfSecret);
      expect((err as Error).message).toContain('[REDACTED]');
    }

    mode = 'hang';
    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toThrow(
      /timed out/i
    );
  });
});
