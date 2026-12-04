// FR-3.5, FR-4.4, FR-4.6, MC-AC18
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import type { McpOperationsResponse } from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { callOperation, fillPathTemplate, validateSchema } from '../src/tools/call.js';
import { buildEverydayTools, buildOperationAnnotations } from '../src/tools/everyday.js';

const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const operationsFixture = JSON.parse(
  readFileSync(join(fixturesDir, 'operations.json'), 'utf8')
) as McpOperationsResponse;

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

describe('tool mapping, annotations, validation, and call path', () => {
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
      body?: unknown;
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
      throw new Error('Unexpected address');
    }
    return { host: `http://127.0.0.1:${addr.port}`, requests };
  }

  it('FR_4_4_everyday_tools_map_summary_input_schema_and_skip_non_tool_entries', () => {
    const tools = buildEverydayTools(operationsFixture.items);
    const names = tools.map((tool) => tool.name);

    expect(names).toEqual(['get_me', 'delete_workspace_grant', 'update_feature', 'create_feature']);
    const createTool = tools.find((tool) => tool.name === 'create_feature');
    expect(createTool?.description).toBe('Create feature or Backlog idea');
    expect(createTool?.inputSchema.type).toBe('object');
    expect(createTool?.inputSchema.required).toEqual(['path', 'body']);
  });

  it('MC_AC18_annotations_set_readOnly_destructive_idempotent_and_openWorld_false', () => {
    expect(
      buildOperationAnnotations({ access: 'read', destructive: false, method: 'GET' })
    ).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });

    expect(
      buildOperationAnnotations({ access: 'write', destructive: true, method: 'DELETE' })
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    });

    expect(
      buildOperationAnnotations({ access: 'write', destructive: false, method: 'PUT' })
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });

    expect(
      buildOperationAnnotations({ access: 'write', destructive: false, method: 'POST' })
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    });
  });

  it('FR_3_5_validate_input_rejects_missing_required_body_field_without_http_call', async () => {
    const createOp = operationsFixture.items.find((item) => item.operationId === 'createFeature');
    expect(createOp?.inputSchema).toBeTruthy();

    const { host, requests } = await startFakeServer(() => ({ status: 200, body: {} }));
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);

    const result = await callOperation(
      client,
      {
        operationId: createOp!.operationId,
        method: createOp!.method,
        path: createOp!.path,
        inputSchema: createOp!.inputSchema!
      },
      {
        path: { id: 'ws-1', projectId: 'proj-1' },
        body: { id: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a601' }
      }
    );

    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('name');
    expect(requests).toHaveLength(0);
  });

  it('FR_3_5_path_template_encodes_slash_and_rejects_dot_segments', () => {
    const encoded = fillPathTemplate('/v1/workspaces/{id}/projects/{projectId}/features', {
      id: 'ws/1',
      projectId: 'proj 2'
    });
    expect(encoded).toEqual({
      ok: true,
      path: '/v1/workspaces/ws%2F1/projects/proj%202/features'
    });

    const traversal = fillPathTemplate('/v1/workspaces/{id}', { id: '..' });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) {
      expect(traversal.error).toContain('path.id');
    }

    const schemaErr = validateSchema(
      { type: 'object', required: ['body'], properties: { body: { type: 'object' } } },
      {}
    );
    expect(schemaErr).toContain('body');
  });

  it('FR_3_5_call_operation_returns_pretty_json_and_structured_content_or_204_status', async () => {
    const deleteOp = operationsFixture.items.find(
      (item) => item.operationId === 'deleteWorkspaceGrant'
    );
    const { host, requests } = await startFakeServer(() => ({ status: 204 }));
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);

    const result = await callOperation(
      client,
      {
        operationId: deleteOp!.operationId,
        method: deleteOp!.method,
        path: deleteOp!.path,
        inputSchema: deleteOp!.inputSchema!
      },
      { path: { id: 'ws/1', grantId: 'g-9' } }
    );

    expect(result.isError).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('DELETE');
    expect(requests[0]?.url).toBe('/mcp/v1/workspaces/ws%2F1/grants/g-9');
    expect(result.structuredContent).toEqual({ status: 204 });
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(JSON.parse(text)).toEqual({ status: 204 });
  });
});
