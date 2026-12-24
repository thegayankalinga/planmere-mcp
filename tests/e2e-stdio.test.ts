// FR-3.5, FR-4.4, FR-4.5, FR-4.6, MC-AC18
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

interface RecordedRequest {
  method: string;
  url: string;
  body: string;
}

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

describe('E2E MCP server over stdio', () => {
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
    handler: (req: RecordedRequest) => { status: number; body?: unknown; contentType?: string }
  ): Promise<{ host: string; requests: RecordedRequest[] }> {
    const requests: RecordedRequest[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const entry: RecordedRequest = {
          method: req.method ?? 'GET',
          url: req.url ?? '',
          body: Buffer.concat(chunks).toString('utf8')
        };
        requests.push(entry);
        const reply = handler(entry);
        if (reply.status === 204) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(reply.status, {
          'content-type': reply.contentType ?? 'application/json'
        });
        res.end(JSON.stringify(reply.body ?? {}));
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected server address');
    }
    return { host: `http://127.0.0.1:${addr.port}`, requests };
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
    const client = new Client({ name: 'planmere-e2e-test', version: '0.1.0' });
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  it('MC_AC18_e2e_stdio_lists_everyday_and_generic_tools_with_annotations', async () => {
    const { host } = await startFakeServer(() => ({ status: 200, body: operationsFixture }));
    const client = await connectStdioClient(host);

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);

    expect(names).toEqual([
      'get_me',
      'delete_workspace_grant',
      'update_feature',
      'create_feature',
      'find_operations',
      'describe_operation',
      'run_operation'
    ]);

    const delTool = listed.tools.find((tool) => tool.name === 'delete_workspace_grant');
    expect(delTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    });

    const getTool = listed.tools.find((tool) => tool.name === 'get_me');
    expect(getTool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });
  });

  it('FR_3_5_e2e_stdio_run_operation_validates_body_encodes_slash_and_rejects_unknown_id', async () => {
    const { host, requests } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') {
        return { status: 200, body: operationsFixture };
      }
      return {
        status: 201,
        body: { created: true, url: req.url, payload: JSON.parse(req.body || '{}') }
      };
    });
    const client = await connectStdioClient(host);

    const invalid = await client.callTool({
      name: 'run_operation',
      arguments: {
        operationId: 'createFeature',
        path: { id: 'ws/1', projectId: 'proj-1' },
        body: { id: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a601' }
      }
    });
    expect(invalid.isError).toBe(true);
    expect(getFirstText(invalid)).toContain('name');
    expect(requests.filter((r) => r.url !== '/mcp/v1/operations')).toHaveLength(0);

    const unknown = await client.callTool({
      name: 'run_operation',
      arguments: { operationId: 'unknownOperation' }
    });
    expect(unknown.isError).toBe(true);
    expect(getFirstText(unknown)).toContain('unknownOperation');
    expect(requests.filter((r) => r.url !== '/mcp/v1/operations')).toHaveLength(0);

    const goodBody = {
      id: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a601',
      name: 'Apple Sign In',
      length: 5
    };
    const valid = await client.callTool({
      name: 'run_operation',
      arguments: {
        operationId: 'createFeature',
        path: { id: 'ws/1', projectId: 'proj-1' },
        query: { dryRun: true },
        body: goodBody,
        detail: 'full'
      }
    });
    expect(valid.isError).toBeUndefined();

    const opCalls = requests.filter((r) => r.url !== '/mcp/v1/operations');
    expect(opCalls).toHaveLength(1);
    expect(opCalls[0]?.method).toBe('POST');
    expect(opCalls[0]?.url).toBe('/mcp/v1/workspaces/ws%2F1/projects/proj-1/features?dryRun=true');
    expect(JSON.parse(opCalls[0]?.body ?? '{}')).toEqual(goodBody);
    expect(valid.structuredContent).toBeUndefined();
    expect(JSON.parse(getFirstText(valid))).toEqual({
      created: true,
      url: '/mcp/v1/workspaces/ws%2F1/projects/proj-1/features?dryRun=true',
      payload: goodBody
    });
  });

  it('FR_4_5_e2e_stdio_returns_403_mcp_key_read_only_as_P8_text_and_respects_read_only_list', async () => {
    const readOnlyList: McpOperationsResponse = {
      contractVersion: operationsFixture.contractVersion,
      items: operationsFixture.items.filter((item) => item.access === 'read')
    };
    const { host } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') {
        return { status: 200, body: operationsFixture };
      }
      return {
        status: 403,
        contentType: 'application/problem+json',
        body: {
          type: 'about:blank',
          title: 'Read-only MCP key',
          status: 403,
          code: 'mcp_key_read_only',
          detail: 'This key cannot perform write operations.'
        }
      };
    });

    const client = await connectStdioClient(host);
    const forbidden = await client.callTool({
      name: 'update_feature',
      arguments: {
        path: { id: 'ws-1', projectId: 'proj-1', featureId: 'f-1' },
        body: { name: 'Renamed' }
      }
    });
    expect(forbidden.isError).toBe(true);
    expect(getFirstText(forbidden)).toBe(
      '403 mcp_key_read_only: Read-only MCP key - This key cannot perform write operations.'
    );

    const { host: roHost } = await startFakeServer(() => ({ status: 200, body: readOnlyList }));
    const roClient = await connectStdioClient(roHost);
    const roTools = await roClient.listTools();
    expect(roTools.tools.map((tool) => tool.name)).toEqual([
      'get_me',
      'find_operations',
      'describe_operation',
      'run_operation'
    ]);
  });
});
