// FR-10, MC-AC27, MC-AC31
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { createToolSuccess } from '../src/tools/call.js';
import { handleEverydayTool } from '../src/tools/everyday.js';
import { handleRunOperation } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { activityFixture } from './fixtures/short-answers/data-detail.js';
import {
  IDS,
  backlogIdeasFixture,
  planFeaturesFixture,
  projectsNorthgateFixture,
  tasksFixture,
  workspacesFixture
} from './fixtures/short-answers/data-items.js';
import { answerChars } from './helpers/answer-size.js';

const wsProjectPathSchema = {
  type: 'object',
  required: ['path'],
  properties: {
    path: {
      type: 'object',
      required: ['id', 'projectId'],
      properties: { id: { type: 'string' }, projectId: { type: 'string' } },
      additionalProperties: false
    },
    query: {
      type: 'object',
      properties: { cursor: { type: 'string' }, limit: { type: 'integer' } },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

const readOp = (
  operationId: string,
  path: string,
  tool: string | null,
  inputSchema: Record<string, unknown> = wsProjectPathSchema
) => ({ operationId, method: 'GET' as const, path, summary: operationId, tags: [], access: 'read' as const, destructive: false, tool, inputSchema });

const s03OperationsFixture: McpOperationsResponse = {
  contractVersion: '0.71.0',
  items: [
    readOp('getMyWorkspaces', '/v1/me/workspaces', 'list_workspaces', { type: 'object', properties: {}, additionalProperties: false }),
    readOp('listProjects', '/v1/workspaces/{id}/projects', 'list_projects', {
      type: 'object', required: ['path'], additionalProperties: false,
      properties: { path: { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false } }
    }),
    readOp('listFeatures', '/v1/workspaces/{id}/projects/{projectId}/features', 'list_features'),
    readOp('listBacklogFeatures', '/v1/workspaces/{id}/projects/{projectId}/backlog', null),
    readOp('listProjectTasks', '/v1/workspaces/{id}/projects/{projectId}/tasks', 'list_tasks')
  ]
};

const makeValidKey = (): string => {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
};
const getText = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content[0]?.type === 'text' ? (r.content[0].text ?? '') : '';

describe('S03 short list formatting', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function makeDeps(replyFor: (url: string) => unknown) {
    const server = createServer((req, res) => {
      const url = req.url ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url === '/mcp/v1/operations' ? s03OperationsFixture : replyFor(url)));
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();
    return { client, operationCache, detailCache: new Map<string, McpOperationDetail>(), secrets: [settings.mcpKey] };
  }

  it('MC_AC27_S03_18_backlog_ideas_short_under_2000_and_full_keeps_every_field', async () => {
    const deps = await makeDeps(() => backlogIdeasFixture);
    const shortRes = await handleEverydayTool(deps, 'list_features', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen }
    });
    expect(shortRes.isError).toBeUndefined();
    expect(shortRes.structuredContent).toBeUndefined();
    expect(answerChars(shortRes)).toBeLessThanOrEqual(SIZE_BUDGETS.backlogIdeas18);
    const lines = getText(shortRes).split('\n');
    expect(lines[0]).toBe('18 features');
    expect(lines).toHaveLength(19);
    expect(lines[1]).toBe('F-01 | backlog | Batch export for weekly snapshots');
    expect(lines[18]).toBe('F-18 | backlog | Show working days between dates');

    const fullRes = await handleEverydayTool(deps, 'list_features', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen },
      detail: 'full'
    });
    expect(fullRes.structuredContent).toBeUndefined();
    expect(JSON.parse(getText(fullRes))).toEqual(backlogIdeasFixture);
  });

  it('MC_AC27_S03_plan_features_include_finish_release_late_and_middle_dash', () => {
    const lines = getText(createToolSuccess(planFeaturesFixture, 200, [], 'short', 'listFeatures')).split('\n');
    expect(lines).toEqual([
      '5 features',
      'F-19 | inProgress | Self-service invoice downloads | 2026-02-13 | 1.2',
      'F-20 | inProgress | Regional tax summary table | 2026-02-18 | 1.2 | late',
      'F-21 | blocked | Automated meter reading sync | 2026-02-27 | 1.2 | late',
      'F-22 | ready | Partner webhook retry queue | 2026-02-25 | 1.3',
      'F-23 | inReview | Audit trail filter drawer | 2026-02-11 | 1.2'
    ]);
    const missing = createToolSuccess(
      {
        items: [
          { code: 'F-30', status: 'ready', name: 'No finish yet', expectedFinish: null, effectiveRelease: { release: { name: '2.0' } }, health: { colour: 'green' } },
          { code: 'F-31', status: 'blocked', name: 'No finish or release', expectedFinish: null, effectiveRelease: null, health: { colour: 'red' } }
        ],
        nextCursor: null
      },
      200, [], 'short', 'listFeatures'
    );
    expect(getText(missing).split('\n').slice(1)).toEqual([
      'F-30 | ready | No finish yet | - | 2.0',
      'F-31 | blocked | No finish or release | - | - | late'
    ]);
  });

  it('MC_AC27_S03_tasks_include_due_person_linked_code_and_private_marker', async () => {
    const deps = await makeDeps(() => tasksFixture);
    const lines = getText(await handleEverydayTool(deps, 'list_tasks', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen } })).split('\n');
    expect(lines[0]).toBe('14 tasks');
    expect(lines[1]).toBe('T-01 | open | Draft invoice PDF footer | 2026-02-14 | Devon Park | F-19');
    expect(lines[6]).toBe('T-06 | open | Prepare support handover note | 2026-02-20 | Devon Park | - | private');
    expect(lines[11]).toBe('T-11 | open | Audit empty state wording');
  });

  it('MC_AC27_S03_pagination_header_shows_total_and_next_cursor', () => {
    const paged = createToolSuccess({ items: tasksFixture.items.slice(0, 2), totalCount: 210, nextCursor: 'tok-abc' }, 200, [], 'short', 'listProjectTasks');
    expect(getText(paged).split('\n')[0]).toBe('2 of 210 tasks, next page: cursor "tok-abc"');

    const actLines = getText(createToolSuccess(activityFixture, 200, [], 'short', 'listProjectActivity')).split('\n');
    expect(actLines[0]).toBe('60 activity entries, next page: cursor "cursor-page-2-token"');
    expect(actLines[1]).toContain('2026-02-12T08:00:00Z');
    expect(actLines[1]).toContain('Devon Park');
    expect(actLines[1]).toContain('Dev laptop');
    expect(actLines[1]).toContain('F-19');
    expect(actLines[1]).toContain('status: ready -> inProgress');
    expect(actLines[10]).toContain('engine');
  });

  it('MC_AC27_S03_workspaces_show_name_and_id', async () => {
    const deps = await makeDeps(() => workspacesFixture);
    const lines = getText(await handleEverydayTool(deps, 'list_workspaces', {})).split('\n');
    expect(lines).toEqual([
      '2 workspaces',
      `Northgate Studio | ${IDS.wsNorthgate}`,
      `Harborline Ops | ${IDS.wsHarborline}`
    ]);
  });

  it('MC_AC27_S03_other_list_kinds_format_using_short_form_table', async () => {
    const deps = await makeDeps(() => projectsNorthgateFixture);
    const projRes = await handleEverydayTool(deps, 'list_projects', { path: { id: IDS.wsNorthgate } });
    expect(getText(projRes).split('\n')).toEqual([
      '2 projects',
      'LMN01 | inProgress | Lumen Portal | 2026-04-30',
      'OPS04 | inProgress | Field Dispatch | 2026-05-15'
    ]);

    const check = (op: string, item: Record<string, unknown>, expected: string) =>
      expect(getText(createToolSuccess({ items: [item] }, 200, [], 'short', op))).toBe(expected);

    check('listProjectReleases', { code: 'R-01', status: 'active', name: '1.2', expectedDate: '2026-04-30', targetDate: '2026-04-28' }, '1 release\nR-01 | active | 1.2 | 2026-04-30');
    check('listProjectMilestones', { code: 'M-01', status: 'planned', name: 'Beta', expectedDate: null, targetDate: '2026-05-01' }, '1 milestone\nM-01 | planned | Beta | 2026-05-01');
    check('listFeatureGroups', { code: 'G-01', name: 'Core', expectedFinish: '2026-04-15', finish: '2026-04-10' }, '1 group\nG-01 | Core | 2026-04-15');
    check('listProjectDependencies', { code: 'D-01', status: 'open', name: 'API keys', dueDate: '2026-03-01', linkedItem: { code: 'F-19' } }, '1 dependency\nD-01 | open | API keys | 2026-03-01 | F-19');
    check('listProjectModules', { name: 'Billing', doneCount: 0, featureCount: 5 }, '1 module\nBilling | 0 | 5');
    check('listWorkspacePeople', { status: 'active', name: 'Devon Park', jobRole: { name: 'Engineer' }, openTrackCount: 0, openTaskCount: 3 }, '1 person\nactive | Devon Park | Engineer | 0 | 3');
    check('listSomethingElse', { code: 'X-01', status: 'open', name: 'Custom entry', dueDate: '2026-03-10' }, '1 item\nX-01 | open | Custom entry | 2026-03-10');
  });

  it('MC_AC27_S03_pipe_and_newlines_in_name_become_space', () => {
    const lines = getText(createToolSuccess(
      { items: [{ code: 'F-01', status: 'ready', name: 'Alpha | Beta\nGamma\r\nDelta', expectedFinish: '2026-03-01' }] },
      200, [], 'short', 'listFeatures'
    )).split('\n');
    expect(lines).toEqual(['1 feature', 'F-01 | ready | Alpha Beta Gamma Delta | 2026-03-01']);
  });

  it('MC_AC27_S03_empty_list_and_unknown_shape_fallback', () => {
    expect(getText(createToolSuccess({ items: [] }, 200, [], 'short', 'listFeatures'))).toBe('0 features');
    expect(getText(createToolSuccess({ items: [] }, 200, []))).toBe('0 items');
    const text = getText(createToolSuccess({ items: [{ id: 'b-1', label: 'Baseline 1' }] }, 200, [], 'short', 'listProjectBaselines'));
    expect(text).toContain('label: Baseline 1');
    expect(text).toContain('detail: "full"');
  });

  it('MC_AC31_S03_warnings_on_list_items_shown_in_full_and_redact_runs', () => {
    const secret = 'pmk_secret_token_should_not_leak';
    const text = getText(createToolSuccess(
      {
        items: [{
          code: 'F-40', status: 'inProgress', name: `Check ${secret}`, expectedFinish: '2026-03-05',
          health: { colour: 'amber' },
          warnings: [{ code: 'pin_breaks_link', text: 'Full warning text must stay visible here.' }]
        }]
      },
      200, [secret], 'short', 'listFeatures'
    ));
    expect(text).toContain('Full warning text must stay visible here.');
    expect(text).not.toContain(secret);
    expect(text).toContain('[REDACTED]');
    expect(text).toContain('late');
  });

  it('MC_AC27_S03_run_operation_uses_list_short_format_by_default', async () => {
    const deps = await makeDeps(() => backlogIdeasFixture);
    const shortRun = await handleRunOperation(deps, {
      operationId: 'listBacklogFeatures',
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen }
    });
    expect(shortRun.isError).toBeUndefined();
    expect(answerChars(shortRun)).toBeLessThanOrEqual(SIZE_BUDGETS.backlogIdeas18);
    expect(getText(shortRun).split('\n')[0]).toBe('18 features');

    const fullRun = await handleRunOperation(deps, {
      operationId: 'listBacklogFeatures',
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen },
      detail: 'full'
    });
    expect(JSON.parse(getText(fullRun))).toEqual(backlogIdeasFixture);
  });
});
