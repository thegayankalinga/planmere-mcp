// FR-4.5, FR-4.6, MC-AC17
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { handleDescribeOperation } from '../src/tools/describe.js';
import { handleFindOperations } from '../src/tools/find.js';
import { handleRunOperation } from '../src/tools/run.js';

const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const operationsFixture = JSON.parse(
  readFileSync(join(fixturesDir, 'operations.json'), 'utf8')
) as McpOperationsResponse;

const baselineDetail: McpOperationDetail = {
  operationId: 'listProjectBaselines',
  method: 'GET',
  path: '/v1/workspaces/{id}/projects/{projectId}/baselines',
  summary: 'List project baselines',
  description: 'Returns saved baselines for a project.',
  tags: ['Baselines'],
  access: 'read',
  destructive: false,
  tool: null,
  inputSchema: {
    type: 'object',
    required: ['path'],
    properties: {
      path: {
        type: 'object',
        required: ['id', 'projectId'],
        properties: {
          id: { type: 'string', minLength: 1 },
          projectId: { type: 'string', minLength: 1 }
        },
        additionalProperties: false
      },
      query: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100 }
        },
        additionalProperties: false
      }
    },
    additionalProperties: false
  },
  successSchema: {
    type: 'object',
    properties: {
      items: { type: 'array', items: { type: 'object' } }
    }
  }
};

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

describe('generic tools (find_operations, describe_operation, run_operation)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
      }
    }
  });

  async function startFakeServer(
    handler: (req: { method: string; url: string; body: string }) => {
      status: number;
      body: unknown;
      contentType?: string;
    }
  ): Promise<{ host: string; requests: Array<{ method: string; url: string; body: string }> }> {
    const requests: Array<{ method: string; url: string; body: string }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const entry = {
          method: req.method ?? 'GET',
          url: req.url ?? '',
          body: Buffer.concat(chunks).toString('utf8')
        };
        requests.push(entry);
        const reply = handler(entry);
        res.writeHead(reply.status, {
          'content-type': reply.contentType ?? 'application/json'
        });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected address');
    }
    return { host: `http://127.0.0.1:${addr.port}`, requests };
  }

  it('FR_4_5_find_operations_matches_words_across_id_summary_path_tags_and_enforces_limit', async () => {
    const { host } = await startFakeServer(() => ({ status: 200, body: operationsFixture }));
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();

    const byTag = await handleFindOperations(
      { operationCache, secrets: [settings.mcpKey] },
      { words: 'baselines project', limit: 5 }
    );
    expect(byTag.isError).toBeUndefined();
    const byTagText = byTag.content[0]?.type === 'text' ? byTag.content[0].text : '';
    const structured = JSON.parse(byTagText) as { items: Array<{ operationId: string }> };
    expect(byTag.structuredContent).toBeUndefined();
    expect(structured.items.map((item) => item.operationId)).toEqual(['listProjectBaselines']);

    const tooMany = await handleFindOperations(
      { operationCache, secrets: [settings.mcpKey] },
      { words: 'feature', limit: 21 }
    );
    expect(tooMany.isError).toBe(true);
    const errText = tooMany.content[0]?.type === 'text' ? tooMany.content[0].text : '';
    expect(errText).toContain('limit');
  });

  it('FR_4_5_describe_operation_fetches_detail_and_run_operation_uses_cached_schema', async () => {
    const { host, requests } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') {
        return { status: 200, body: operationsFixture };
      }
      if (req.url === '/mcp/v1/operations/listProjectBaselines') {
        return { status: 200, body: baselineDetail };
      }
      if (req.url === '/mcp/v1/workspaces/ws-1/projects/proj-1/baselines?limit=10') {
        return { status: 200, body: { items: [{ id: 'b-1' }] } };
      }
      return { status: 404, body: { title: 'Not Found', status: 404, code: 'not_found' } };
    });

    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    const detailCache = new Map<string, McpOperationDetail>();
    await operationCache.load();

    const described = await handleDescribeOperation(
      { client, operationCache, detailCache, secrets: [settings.mcpKey] },
      { operationId: 'listProjectBaselines' }
    );
    expect(described.isError).toBeUndefined();
    expect(described.structuredContent).toBeUndefined();
    const describedText = described.content[0]?.type === 'text' ? described.content[0].text : '';
    expect(JSON.parse(describedText)).toEqual(baselineDetail);

    const ran = await handleRunOperation(
      { client, operationCache, detailCache, secrets: [settings.mcpKey] },
      {
        operationId: 'listProjectBaselines',
        path: { id: 'ws-1', projectId: 'proj-1' },
        query: { limit: 10 },
        detail: 'full'
      }
    );
    expect(ran.isError).toBeUndefined();
    expect(ran.structuredContent).toBeUndefined();
    const ranText = ran.content[0]?.type === 'text' ? ran.content[0].text : '';
    expect(ranText).toBe(JSON.stringify({ items: [{ id: 'b-1' }] }));
    expect(requests.map((r) => r.url)).toEqual([
      '/mcp/v1/operations',
      '/mcp/v1/operations/listProjectBaselines',
      '/mcp/v1/workspaces/ws-1/projects/proj-1/baselines?limit=10'
    ]);
  });

  it('FR_4_5_run_operation_unknown_operationId_returns_tool_error_without_http_call', async () => {
    const { host, requests } = await startFakeServer(() => ({
      status: 200,
      body: operationsFixture
    }));
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    const detailCache = new Map<string, McpOperationDetail>();
    await operationCache.load();

    const result = await handleRunOperation(
      { client, operationCache, detailCache, secrets: [settings.mcpKey] },
      { operationId: 'doesNotExist' }
    );

    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('doesNotExist');
    expect(requests).toHaveLength(1);
  });
});
