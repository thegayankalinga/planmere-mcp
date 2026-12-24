// FR-4.2, FR-4.5, MC-AC17
import { readFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ToolListChangedNotificationSchema,
  type JSONRPCMessage
} from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { createPlanmereServer } from '../src/index.js';
import {
  OPERATIONS_CACHE_TTL_MS,
  OperationListCache,
  type McpOperationSummary,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const operationsFixture = JSON.parse(
  readFileSync(join(repoRoot, 'tests', 'fixtures', 'operations.json'), 'utf8')
) as McpOperationsResponse;

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

class StreamClientTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  private readonly input: PassThrough;
  private readonly output: PassThrough;
  private buffer = '';

  constructor(input: PassThrough, output: PassThrough) {
    this.input = input;
    this.output = output;
  }

  async start(): Promise<void> {
    this.input.setEncoding('utf8');
    this.input.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line.length > 0) {
          this.onmessage?.(JSON.parse(line) as JSONRPCMessage);
        }
        idx = this.buffer.indexOf('\n');
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  async close(): Promise<void> {
    this.output.end();
    this.input.destroy();
    this.onclose?.();
  }
}

describe('E2E reload over stdio (MC-AC17)', () => {
  const servers: HttpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
      }
    }
  });

  it('MC_AC17_new_entry_added_to_fake_list_appears_in_find_operations_and_emits_list_changed', async () => {
    const dynamicItems: McpOperationSummary[] = [...operationsFixture.items];
    let contractVersion = operationsFixture.contractVersion;

    const httpServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ contractVersion, items: dynamicItems }));
    });
    await new Promise<void>((resolveListen) => httpServer.listen(0, '127.0.0.1', resolveListen));
    servers.push(httpServer);
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected address');
    }

    let fakeNow = Date.parse('2026-12-04T10:00:00.000Z');
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` },
      { allowLocalhostHttp: true }
    );
    const httpClient = new McpHttpClient(settings);
    const operationCache = new OperationListCache(httpClient, { now: () => fakeNow });

    const runtime = createPlanmereServer({ settings, client: httpClient, operationCache });
    await runtime.loadInitialOperations();

    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const serverTransport = new StdioServerTransport(clientToServer, serverToClient);
    const clientTransport = new StreamClientTransport(serverToClient, clientToServer);

    let listChangedCount = 0;
    const mcpClient = new Client({ name: 'reload-test-client', version: '0.1.0' });
    mcpClient.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      listChangedCount += 1;
    });

    await runtime.server.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    try {
      const before = await mcpClient.callTool({
        name: 'find_operations',
        arguments: { words: 'milestones' }
      });
      const beforeText = Array.isArray(before.content) && before.content[0]?.type === 'text' ? before.content[0].text : '';
      const beforeStructured = JSON.parse(beforeText) as { items: Array<{ operationId: string }> };
      expect(before.structuredContent).toBeUndefined();
      expect(beforeStructured.items).toHaveLength(0);

      contractVersion = '0.40.0';
      dynamicItems.push({
        operationId: 'listProjectMilestones',
        method: 'GET',
        path: '/v1/workspaces/{id}/projects/{projectId}/milestones',
        summary: 'List project milestones',
        tags: ['Milestones'],
        access: 'read',
        destructive: false,
        tool: 'list_milestones',
        inputSchema: {
          type: 'object',
          required: ['path'],
          properties: {
            path: {
              type: 'object',
              required: ['id', 'projectId'],
              properties: {
                id: { type: 'string' },
                projectId: { type: 'string' }
              },
              additionalProperties: false
            }
          },
          additionalProperties: false
        }
      });

      fakeNow += OPERATIONS_CACHE_TTL_MS;

      const after = await mcpClient.callTool({
        name: 'find_operations',
        arguments: { words: 'milestones' }
      });
      const afterText = Array.isArray(after.content) && after.content[0]?.type === 'text' ? after.content[0].text : '';
      const afterStructured = JSON.parse(afterText) as { items: Array<{ operationId: string }> };
      expect(after.structuredContent).toBeUndefined();
      expect(afterStructured.items.map((item) => item.operationId)).toEqual([
        'listProjectMilestones'
      ]);

      await new Promise((resolveTick) => setTimeout(resolveTick, 25));
      expect(listChangedCount).toBe(1);

      const listed = await mcpClient.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain('list_milestones');
    } finally {
      await mcpClient.close();
      await runtime.server.close();
    }
  });
});
