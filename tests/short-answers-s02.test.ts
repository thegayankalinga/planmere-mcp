// FR-10, MC-AC27, MC-AC31
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { formatGeneralShort } from '../src/format/general-short.js';
import { SHORT_FORM_TABLE } from '../src/format/short-table.js';
import { McpHttpClient } from '../src/http/client.js';
import { OperationListCache, type McpOperationDetail, type McpOperationsResponse } from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { callOperation, createToolSuccess } from '../src/tools/call.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { RUN_OPERATION_TOOL, handleRunOperation } from '../src/tools/run.js';
import { featureWithTracksFixture } from './fixtures/short-answers/data-detail.js';
import { backlogIdeasFixture } from './fixtures/short-answers/data-items.js';

const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const operationsFixture = JSON.parse(
  readFileSync(join(fixturesDir, 'operations.json'), 'utf8')
) as McpOperationsResponse;

type Req = { method: string; url: string; body: string };

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function getText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.type === 'text' ? (result.content[0].text ?? '') : '';
}

describe('S02 one text answer, detail, and short-form table', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  });

  async function startFakeServer(
    handler: (req: Req) => { status: number; body?: unknown; contentType?: string }
  ): Promise<{ host: string; requests: Req[] }> {
    const requests: Req[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const entry = { method: req.method ?? 'GET', url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') };
        requests.push(entry);
        const reply = handler(entry);
        if (reply.status === 204) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(reply.status, { 'content-type': reply.contentType ?? 'application/json' });
        res.end(JSON.stringify(reply.body ?? {}));
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    return { host: `http://127.0.0.1:${addr.port}`, requests };
  }

  async function makeDeps(host: string) {
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    const detailCache = new Map<string, McpOperationDetail>();
    await operationCache.load();
    return { client, operationCache, detailCache, secrets: [settings.mcpKey] };
  }

  it('MC_AC27_S02_single_text_answer_no_structuredContent_no_pretty_print', () => {
    const shortRes = createToolSuccess(featureWithTracksFixture, 200, [], 'short');
    expect(shortRes.structuredContent).toBeUndefined();
    expect(shortRes.content).toHaveLength(1);
    expect(shortRes.content[0]?.type).toBe('text');

    const fullRes = createToolSuccess(featureWithTracksFixture, 200, [], 'full');
    expect(fullRes.structuredContent).toBeUndefined();
    expect(fullRes.content).toHaveLength(1);
    const fullText = getText(fullRes);
    expect(fullText).toBe(JSON.stringify(featureWithTracksFixture));
    expect(fullText).not.toContain('\n  ');
  });

  it('MC_AC27_S02_detail_full_returns_every_api_field_as_compact_json', async () => {
    const { host } = await startFakeServer((req) =>
      req.url === '/mcp/v1/operations'
        ? { status: 200, body: operationsFixture }
        : { status: 200, body: backlogIdeasFixture }
    );
    const deps = await makeDeps(host);

    const everydayFull = await handleEverydayTool(deps, 'get_me', { detail: 'full' });
    expect(everydayFull.isError).toBeUndefined();
    expect(everydayFull.structuredContent).toBeUndefined();
    expect(getText(everydayFull)).toBe(JSON.stringify(backlogIdeasFixture));
    expect(JSON.parse(getText(everydayFull))).toEqual(backlogIdeasFixture);

    const runFull = await handleRunOperation(deps, { operationId: 'getCurrentUser', detail: 'full' });
    expect(runFull.isError).toBeUndefined();
    expect(runFull.structuredContent).toBeUndefined();
    expect(getText(runFull)).toBe(JSON.stringify(backlogIdeasFixture));
  });

  it('MC_AC27_S02_detail_short_is_default_and_invalid_detail_errors_without_http_call', async () => {
    const sample = {
      id: '01950000-0001-7000-8000-000000000001',
      name: 'Alpha',
      count: 0,
      archived: false,
      note: null,
      allowedActions: [{ action: 'edit', allowed: true }],
      version: 3
    };
    const { host, requests } = await startFakeServer((req) =>
      req.url === '/mcp/v1/operations' ? { status: 200, body: operationsFixture } : { status: 200, body: sample }
    );
    const deps = await makeDeps(host);

    const defaultRes = await handleEverydayTool(deps, 'get_me', {});
    expect(defaultRes.isError).toBeUndefined();
    expect(defaultRes.structuredContent).toBeUndefined();
    const defaultText = getText(defaultRes);
    expect(defaultText).toContain('name: Alpha');
    expect(defaultText).toContain('count: 0');
    expect(defaultText).not.toContain('01950000-0001');
    expect(defaultText).not.toContain('allowedActions:');
    expect(defaultText).not.toContain('version:');
    expect(defaultText).not.toContain('archived:');
    expect(defaultText).toContain('detail: "full"');

    const beforeInvalid = requests.length;
    const badEveryday = await handleEverydayTool(deps, 'get_me', { detail: 'verbose' });
    expect(badEveryday.isError).toBe(true);
    expect(getText(badEveryday)).toContain('detail');
    expect(requests.length).toBe(beforeInvalid);

    const badRun = await handleRunOperation(deps, { operationId: 'getCurrentUser', detail: 'summary' });
    expect(badRun.isError).toBe(true);
    expect(requests.length).toBe(beforeInvalid);
  });

  it('MC_AC27_S02_detail_stripped_before_validating_against_original_schema', async () => {
    const createOp = operationsFixture.items.find((item) => item.operationId === 'createFeature');
    expect(createOp?.inputSchema).toBeTruthy();
    const { host, requests } = await startFakeServer(() => ({
      status: 201,
      body: { id: 'f-1', code: 'F-01', name: 'New item', version: 1 }
    }));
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
        body: { id: '01923f6e-5c42-7a1a-96e5-4d2c8fb6a601', name: 'New item', length: 3 },
        detail: 'full'
      }
    );
    expect(result.isError).toBeUndefined();
    expect(requests).toHaveLength(1);
    const bodySent = JSON.parse(requests[0]?.body ?? '{}') as Record<string, unknown>;
    expect('detail' in bodySent).toBe(false);
    expect(getText(result)).toBe('{"id":"f-1","code":"F-01","name":"New item","version":1}');
  });

  it('MC_AC27_S02_short_form_table_covers_all_11_kinds_as_plain_data', () => {
    const expectedKinds = [
      'feature', 'task', 'release', 'milestone', 'project',
      'workspace', 'group', 'dependency', 'module', 'person', 'activity'
    ];
    expect(Object.keys(SHORT_FORM_TABLE).sort()).toEqual([...expectedKinds].sort());
    for (const kind of expectedKinds) {
      const fields = SHORT_FORM_TABLE[kind as keyof typeof SHORT_FORM_TABLE];
      expect(Array.isArray(fields)).toBe(true);
      expect(fields.length).toBeGreaterThan(0);
      for (const field of fields) {
        expect(typeof field).toBe('string');
        expect(field.length).toBeGreaterThan(0);
      }
    }
    expect(JSON.parse(JSON.stringify(SHORT_FORM_TABLE))).toEqual(SHORT_FORM_TABLE);
    expect(SHORT_FORM_TABLE.workspace).toEqual(['name', 'id']);
    expect(SHORT_FORM_TABLE.feature[0]).toBe('code');
    expect(SHORT_FORM_TABLE.task[0]).toBe('code');
  });

  it('MC_AC27_S02_general_short_form_omits_empty_false_allowedActions_ids_versions_and_names_them', () => {
    const input = {
      id: '01950000-0001-7000-8000-000000000001',
      projectId: '01950000-0002-7000-8000-000000000001',
      code: 'X-01',
      name: 'Custom record',
      notes: 'Keep every single word of this note without cutting.',
      emptyStr: '',
      missing: null,
      emptyArr: [],
      emptyObj: {},
      active: true,
      archived: false,
      retries: 0,
      version: 7,
      allowedActions: [{ action: 'edit', allowed: true }]
    };

    const output = formatGeneralShort(input);
    const lines = output.split('\n');
    expect(lines).toContain('code: X-01');
    expect(lines).toContain('name: Custom record');
    expect(lines).toContain('notes: Keep every single word of this note without cutting.');
    expect(lines).toContain('active: true');
    expect(lines).toContain('retries: 0');
    expect(output).not.toContain('01950000-0001');
    expect(output).not.toContain('01950000-0002');
    expect(output).not.toContain('emptyStr');
    expect(output).not.toContain('missing');
    expect(output).not.toContain('emptyArr');
    expect(output).not.toContain('emptyObj');
    expect(output).not.toContain('archived');
    expect(output).not.toContain('version: 7');

    const lastLine = lines[lines.length - 1] ?? '';
    expect(lastLine).toContain('Left out:');
    expect(lastLine).toContain('allowedActions');
    expect(lastLine).toContain('version');
    expect(lastLine).toContain('empty');
    expect(lastLine).toContain('false');
    expect(lastLine).toContain('detail: "full"');
  });

  it('MC_AC27_S02_redact_runs_over_both_short_and_full_answers', () => {
    const key = makeValidKey();
    const cfSecret = 'cf-super-secret-value-99';
    const payload = { name: `Leak ${key} and ${cfSecret}`, id: 'abc' };

    for (const mode of ['short', 'full'] as const) {
      const res = createToolSuccess(payload, 200, [key, cfSecret], mode);
      const text = getText(res);
      expect(text).not.toContain(key);
      expect(text).not.toContain(cfSecret);
      expect(text).toContain('[REDACTED]');
    }
  });

  it('MC_AC27_S02_hints_preserved_and_detail_exposed_on_everyday_and_run_operation_tools', () => {
    const expectedDetail = {
      type: 'string',
      enum: ['short', 'full'],
      description: 'Answer size: short (default) or full.'
    };
    const tools = buildEverydayTools(operationsFixture.items);
    for (const tool of tools) {
      const props = tool.inputSchema.properties as Record<string, unknown> | undefined;
      expect(props?.detail).toEqual(expectedDetail);
      expect(tool.annotations?.openWorldHint).toBe(false);
    }

    const delTool = tools.find((t) => t.name === 'delete_workspace_grant');
    expect(delTool?.annotations?.destructiveHint).toBe(true);
    expect(delTool?.annotations?.readOnlyHint).toBe(false);

    const getTool = tools.find((t) => t.name === 'get_me');
    expect(getTool?.annotations?.readOnlyHint).toBe(true);
    expect(getTool?.annotations?.destructiveHint).toBe(false);

    const runProps = RUN_OPERATION_TOOL.inputSchema.properties as Record<string, unknown>;
    expect(runProps.detail).toEqual(expectedDetail);
    expect(RUN_OPERATION_TOOL.annotations?.destructiveHint).toBe(true);
  });
});
