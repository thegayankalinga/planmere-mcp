// FR-10.11, FR-10.13, MC-AC32
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { IdResolverCache } from '../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { createToolSuccess, validateSchema } from '../src/tools/call.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { IDS, tasksFixture } from './fixtures/short-answers/data-items.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';

const MIN_HEADROOM_CHARS = 1_300;
const FEATURE_ID = '01950000-000a-7000-8000-000000000019';

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZn01t';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function getText(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === 'text' ? first.text : '';
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function loadAllContractToolsOps() {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  return [...base, ...(activity ? [activity] : [])];
}

describe('N01 contract sync, tool-size headroom, and task short form (FR-10.11, FR-10.13, MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function startFakeServer(
    handler: (req: { method: string; url: string; body: string }) => { status: number; body: unknown }
  ): Promise<{ host: string; calls: Array<{ method: string; url: string; body: string }> }> {
    const calls: Array<{ method: string; url: string; body: string }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const entry = {
          method: req.method ?? 'GET',
          url: req.url ?? '',
          body: Buffer.concat(chunks).toString('utf8')
        };
        calls.push(entry);
        const reply = handler(entry);
        sendJson(res, reply.status, reply.body);
      });
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    return { host: `http://127.0.0.1:${addr.port}`, calls };
  }

  it('MC_AC32_N01_all_tools_fit_under_20000_with_at_least_1300_chars_free', () => {
    const ops = loadAllContractToolsOps();
    const everyday = buildEverydayTools(ops);
    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    const totalChars = JSON.stringify(allTools).length;
    const headroom = SIZE_BUDGETS.everydayTools - totalChars;

    expect(totalChars).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools - MIN_HEADROOM_CHARS);
    expect(headroom).toBeGreaterThanOrEqual(MIN_HEADROOM_CHARS);

    for (const tool of allTools) {
      const ann = tool.annotations;
      expect(ann?.openWorldHint, `${tool.name} openWorldHint`).toBe(false);
      expect(ann?.readOnlyHint, `${tool.name} readOnlyHint=false`).not.toBe(false);
      expect(ann?.idempotentHint, `${tool.name} idempotentHint=false`).not.toBe(false);
      if (ann?.readOnlyHint === true) {
        expect(ann.destructiveHint, `${tool.name} read tool destructiveHint`).toBeUndefined();
        expect(ann.idempotentHint, `${tool.name} read tool idempotentHint`).toBeUndefined();
      } else {
        expect(typeof ann?.destructiveHint, `${tool.name} write tool destructiveHint`).toBe('boolean');
      }
    }
  });

  it('MC_AC32_N01_wrong_decisions_rejected_against_original_operation_schema', async () => {
    const statusOp = loadContractOp('changeFeatureStatus');
    expect(statusOp?.inputSchema).toBeDefined();
    const opList: McpOperationsResponse = { contractVersion: '0.73.1', items: [statusOp!] };

    const { host, calls } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') return { status: 200, body: opList };
      return { status: 200, body: { code: 'F-19', status: 'done' } };
    });

    const key = makeValidKey();
    const settings = readSettings(
      { PLANMERE_MCP_KEY: key, PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();

    const invalidPayload = {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEATURE_ID },
      body: {
        to: 'inProgress',
        basedOnVersion: 7,
        decisions: [{ questionId: 'q-1', choice: 'invalid_choice_value' }]
      }
    };

    const expectedError = validateSchema(statusOp!.inputSchema!, invalidPayload);
    expect(expectedError).toBeDefined();

    const res = await handleEverydayTool(
      {
        client,
        operationCache,
        detailCache: new Map<string, McpOperationDetail>(),
        idCache: new IdResolverCache(),
        secrets: [key]
      },
      'set_feature_status',
      invalidPayload
    );

    expect(res.isError).toBe(true);
    expect(getText(res)).toBe(expectedError);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('MC_AC32_N01_agent_answers_preview_using_only_short_preview_output', async () => {
    const statusOp = loadContractOp('changeFeatureStatus');
    expect(statusOp?.inputSchema).toBeDefined();
    const opList: McpOperationsResponse = { contractVersion: '0.73.1', items: [statusOp!] };

    const { host, calls } = await startFakeServer((req) => {
      if (req.url === '/mcp/v1/operations') return { status: 200, body: opList };
      const parsed = JSON.parse(req.body || '{}') as Record<string, unknown>;
      if (parsed.dryRun === true) {
        return {
          status: 200,
          body: {
            basedOnVersion: 7,
            moves: [],
            warnings: [],
            questions: [
              {
                questionId: 'q-pin-1',
                text: 'Keep the pinned start date?',
                choices: ['keep_pin', 'drop_pin']
              }
            ]
          }
        };
      }
      return {
        status: 200,
        body: { code: 'F-19', status: 'inProgress', warnings: [] }
      };
    });

    const key = makeValidKey();
    const settings = readSettings(
      { PLANMERE_MCP_KEY: key, PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();
    const deps = {
      client,
      operationCache,
      detailCache: new Map<string, McpOperationDetail>(),
      idCache: new IdResolverCache(),
      secrets: [key]
    };

    const previewRes = await handleEverydayTool(deps, 'set_feature_status', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEATURE_ID },
      body: { to: 'inProgress', dryRun: true }
    });
    expect(previewRes.isError).toBeUndefined();
    const previewText = getText(previewRes);

    const qMatch = /question \[([^\]]+)\]:[^\n]*choices: ([^\n]+)/.exec(previewText);
    const vMatch = /basedOnVersion: (\d+)/.exec(previewText);
    expect(qMatch).not.toBeNull();
    expect(vMatch).not.toBeNull();

    const questionId = qMatch![1]!;
    const firstChoice = qMatch![2]!.split(',')[0]!.trim();
    const basedOnVersion = Number(vMatch![1]!);

    const commitRes = await handleEverydayTool(deps, 'set_feature_status', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEATURE_ID },
      body: {
        to: 'inProgress',
        basedOnVersion,
        decisions: [{ questionId, choice: firstChoice }]
      }
    });
    expect(commitRes.isError).toBeUndefined();
    expect(getText(commitRes)).toContain('F-19 | inProgress');

    const postCalls = calls.filter((c) => c.method === 'POST');
    expect(postCalls).toHaveLength(2);
    expect(JSON.parse(postCalls[1]!.body)).toEqual({
      to: 'inProgress',
      basedOnVersion: 7,
      decisions: [{ questionId: 'q-pin-1', choice: 'keep_pin' }]
    });
  });

  it('FR_10_13_N01_task_short_form_includes_steps_group_waitsFor_only_when_present', () => {
    const baseLines = getText(
      createToolSuccess(tasksFixture, 200, [], 'short', 'listProjectTasks')
    ).split('\n');
    expect(baseLines[0]).toBe('14 tasks');
    expect(baseLines[1]).toBe('T-01 | open | Draft invoice PDF footer | 2026-02-14 | Devon Park | F-19');
    expect(baseLines[6]).toBe('T-06 | open | Prepare support handover note | 2026-02-20 | Devon Park | - | private');
    expect(baseLines[11]).toBe('T-11 | open | Audit empty state wording');

    const baseTask = tasksFixture.items[0]!;
    const enrichedTask = {
      ...baseTask,
      code: 'T-32',
      name: 'Add the shop address',
      steps: { done: 2, total: 6 },
      group: { kind: 'task' as const, id: '01950000-0014-7000-8000-000000000030', code: 'T-30', name: 'Onboarding' },
      waitsFor: [
        { id: '01950000-0014-7000-8000-000000000031', code: 'T-31', name: 'Upload papers', status: 'open' as const }
      ]
    };
    const stepsOnlyTask = {
      ...tasksFixture.items[10]!,
      code: 'T-33',
      name: 'Checklist task',
      steps: { done: 1, total: 3 }
    };

    const listText = getText(
      createToolSuccess(
        { items: [enrichedTask, stepsOnlyTask], nextCursor: null, totalCount: 2 },
        200,
        [],
        'short',
        'listProjectTasks'
      )
    );
    const listLines = listText.split('\n');
    expect(listLines[1]).toBe(
      'T-32 | open | Add the shop address | 2026-02-14 | Devon Park | F-19 | 2 of 6 | T-30 | waits for T-31'
    );
    expect(listLines[2]).toBe('T-33 | open | Checklist task | 1 of 3');

    const itemText = getText(
      createToolSuccess(enrichedTask, 200, [], 'short', 'getProjectTask')
    );
    expect(itemText).toContain('steps: 2 of 6');
    expect(itemText).toContain('group: T-30 Onboarding');
    expect(itemText).toContain('waits for T-31');

    const plainItemText = getText(
      createToolSuccess(baseTask, 200, [], 'short', 'getProjectTask')
    );
    expect(plainItemText).not.toContain('steps:');
    expect(plainItemText).not.toContain('group:');
    expect(plainItemText).not.toContain('waits for');
  });
});
