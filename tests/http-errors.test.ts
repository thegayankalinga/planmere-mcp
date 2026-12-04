// FR-2.1, FR-3.3, MC-AC20
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { parseRetryAfterSeconds } from '../src/http/errors.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';

function makeValidKey(): string {
  const payload = 'pmk_ABCDEFGH0123456789abcdefgh0123456789ABCD';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function sendProblem(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { 'content-type': 'application/problem+json' });
  res.end(JSON.stringify(body));
}

describe('HTTP error mapping', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }
  });

  async function createClientWithReply(
    replyFn: (index: number, res: ServerResponse) => void
  ): Promise<McpHttpClient> {
    let index = 0;
    const server = createServer((_req, res) => {
      replyFn(index, res);
      index += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected address');
    }
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` },
      { allowLocalhostHttp: true }
    );
    return new McpHttpClient(settings);
  }

  it('MC_AC20_maps_426_to_update_text', async () => {
    const client = await createClientWithReply((_i, res) => {
      sendProblem(res, 426, {
        type: 'about:blank',
        title: 'Upgrade Required',
        status: 426,
        code: 'app_update_required',
        detail: 'Client version is no longer supported.'
      });
    });

    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 426,
      message:
        'This Planmere MCP program is too old. Update it: npx -y @planmere/mcp@latest, or download the new planmere.mcpb.'
    });
  });

  it('FR_2_1_maps_401_to_invalid_expired_or_revoked_key_text', async () => {
    const client = await createClientWithReply((_i, res) => {
      sendProblem(res, 401, {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'unauthorized',
        detail: 'Invalid MCP key.'
      });
    });

    await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
      status: 401,
      message:
        'The Planmere MCP key is invalid, expired or revoked. Make a new key in Planmere Settings > MCP.'
    });
  });

  it('FR_2_1_maps_403_with_each_mcp_error_code', async () => {
    const cases = [
      { code: 'mcp_access_required', detail: 'MCP access is not enabled for this account.' },
      { code: 'mcp_operation_blocked', detail: 'This operation is not available over MCP.' },
      {
        code: 'mcp_key_read_only',
        detail: 'This MCP key is read-only and cannot perform write operations.'
      },
      { code: 'mcp_disabled_for_workspace', detail: 'MCP access is turned off for this workspace.' },
      {
        code: 'mcp_key_too_old',
        detail: "This MCP key is older than the workspace's maximum allowed key age."
      }
    ];

    const client = await createClientWithReply((i, res) => {
      const current = cases[i]!;
      sendProblem(res, 403, {
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        code: current.code,
        detail: current.detail
      });
    });

    for (const c of cases) {
      await expect(client.request({ method: 'GET', path: '/operations' })).rejects.toMatchObject({
        status: 403,
        code: c.code,
        message: `403 ${c.code}: Forbidden - ${c.detail}`
      });
    }
  });

  it('MC_AC20_parses_retry_after_seconds_and_http_date', () => {
    const now = Date.UTC(2026, 11, 4, 10, 0, 0);
    expect(parseRetryAfterSeconds('5', now)).toBe(5);
    expect(parseRetryAfterSeconds('Fri, 04 Dec 2026 10:00:08 GMT', now)).toBe(8);
    expect(parseRetryAfterSeconds('invalid', now)).toBeUndefined();
    expect(parseRetryAfterSeconds(null, now)).toBeUndefined();
  });
});
