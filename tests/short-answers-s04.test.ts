// FR-10, MC-AC31
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { OperationListCache, type McpOperationDetail, type McpOperationsResponse } from '../src/operations/list.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { createToolSuccess } from '../src/tools/call.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { handleRunOperation } from '../src/tools/run.js';
import { changePreviewFixture, featureWithTracksFixture } from './fixtures/short-answers/data-detail.js';
import { IDS, planFeaturesFixture, tasksFixture } from './fixtures/short-answers/data-items.js';

const itemSchema = (idKey: string) => ({
  type: 'object',
  required: ['path'],
  properties: {
    path: {
      type: 'object',
      required: ['id', 'projectId', idKey],
      properties: { id: { type: 'string' }, projectId: { type: 'string' }, [idKey]: { type: 'string' } },
      additionalProperties: false
    },
    query: { type: 'object' },
    body: { type: 'object' }
  },
  additionalProperties: false
});

const op = (
  operationId: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  tool: string | null,
  inputSchema: Record<string, unknown>
) => ({ operationId, method, path, summary: operationId, tags: [], access: method === 'GET' ? 'read' as const : 'write' as const, destructive: false, tool, inputSchema });

const s04OperationsFixture: McpOperationsResponse = {
  contractVersion: '0.71.0',
  items: [
    op('getFeature', 'GET', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}', 'get_feature', itemSchema('featureId')),
    op('getProjectTask', 'GET', '/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}', 'get_task', itemSchema('taskId')),
    op('changeFeatureStatus', 'POST', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}/status', 'set_feature_status', itemSchema('featureId')),
    op('updateFeature', 'PATCH', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}', 'update_feature', itemSchema('featureId')),
    op('updateFeatureSpec', 'PUT', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}/spec', 'update_feature_spec', itemSchema('featureId')),
    op('updateProjectTask', 'PATCH', '/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}', 'update_task', itemSchema('taskId')),
    op('bulkUpdateFeatures', 'POST', '/v1/workspaces/{id}/projects/{projectId}/features/bulk', null, {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'object', required: ['id', 'projectId'], properties: { id: { type: 'string' }, projectId: { type: 'string' } }, additionalProperties: false },
        body: { type: 'object' }
      },
      additionalProperties: false
    })
  ]
};

const makeValidKey = (): string => {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
};
const getText = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content[0]?.type === 'text' ? (r.content[0].text ?? '') : '';

describe('S04 one item, saves, previews, and errors', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function makeDeps(handler: (url: string, res: ServerResponse) => void) {
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/mcp/v1/operations') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(s04OperationsFixture));
          return;
        }
        handler(req.url ?? '', res);
      });
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    const settings = readSettings({ PLANMERE_MCP_KEY: makeValidKey(), PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` }, { allowLocalhostHttp: true });
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();
    return { client, operationCache, detailCache: new Map<string, McpOperationDetail>(), secrets: [settings.mcpKey] };
  }

  const sendJson = (res: ServerResponse, status: number, body: unknown, contentType = 'application/json') => {
    res.writeHead(status, { 'content-type': contentType });
    res.end(JSON.stringify(body));
  };

  it('MC_AC31_S04_one_feature_shows_tracks_waiting_warnings_links_no_allowed_actions_ids_or_versions', async () => {
    const blockedFeature = {
      ...featureWithTracksFixture,
      status: 'blocked',
      statusReason: 'Waiting on staging certificate renewal.',
      waitingFor: planFeaturesFixture.items[2]!.waitingFor,
      tracksSummary: featureWithTracksFixture.tracksSummary.map((t, i) => (i === 2 ? { ...t, blockedNote: 'TLS cert expired on staging.' } : t))
    };
    const deps = await makeDeps((_u, res) => sendJson(res, 200, blockedFeature));
    const res = await handleEverydayTool(deps, 'get_feature', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: blockedFeature.id } });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toBeUndefined();
    const text = getText(res);
    const lines = text.split('\n');
    expect(lines[0]).toBe('F-19 | blocked | Self-service invoice downloads');
    expect(text).toContain('Discovery | done | Nora Lind');
    expect(text).toContain('Design | done | Mina Sato');
    expect(text).toContain('Backend | inProgress | Tariq Bell | blocked: TLS cert expired on staging.');
    expect(text).toContain('Rollout | notStarted | Devon Park');
    expect(text).toContain('waiting: Blocked by open task T-03.');
    expect(text).toContain('warning: Rollout starts before QA finishes if QA slips past 12 Feb.');
    expect(text).toContain('links out: F-20 (FS)');
    expect(text).toContain('statusReason: Waiting on staging certificate renewal.');
    expect(text).not.toContain(blockedFeature.id);
    expect(text).not.toContain(blockedFeature.tracksSummary[0]!.trackId);
    expect(text).not.toContain('allowedActions:');
    expect(text).not.toContain('version: 8');
    expect(lines[lines.length - 1]).toContain('Left out:');
    expect(lines[lines.length - 1]).toContain('detail: "full"');

    const fullRes = await handleEverydayTool(deps, 'get_feature', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: blockedFeature.id }, detail: 'full' });
    expect(JSON.parse(getText(fullRes))).toEqual(blockedFeature);
  });

  it('MC_AC31_S04_one_task_shows_notes_complete_and_omits_empty_false_ids_versions_allowed_actions', async () => {
    const longNote = 'Line 1: Keep VAT number.\nLine 2: Keep billing address.\n' + 'Detail clause. '.repeat(40);
    const task = { ...tasksFixture.items[0]!, notes: longNote, blocks: true, private: false };
    const deps = await makeDeps((_u, res) => sendJson(res, 200, task));
    const res = await handleEverydayTool(deps, 'get_task', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, taskId: task.id } });
    const text = getText(res);
    const lines = text.split('\n');
    expect(lines[0]).toBe('T-01 | open | Draft invoice PDF footer');
    expect(text).toContain(`notes: ${longNote}`);
    expect(text).toContain('assignee: Devon Park');
    expect(text).toContain('linkedItem: F-19 Self-service invoice downloads');
    expect(text).toContain('blocks: true');
    expect(text).not.toContain('private:');
    expect(text).not.toContain(task.id);
    expect(text).not.toContain('allowedActions:');
    expect(text).not.toContain('version: 2');
    expect(lines[lines.length - 1]).toContain('detail: "full"');
  });

  it('MC_AC31_S04_save_feature_status_one_line_tracks_done_and_warnings_in_full', async () => {
    const saved = {
      ...featureWithTracksFixture,
      status: 'done',
      completionDate: '2026-02-13',
      tracksSummary: featureWithTracksFixture.tracksSummary.map((t) => ({ ...t, level: 'done', label: 'Done', actualDone: '2026-02-13' }))
    };
    const deps = await makeDeps((_u, res) => sendJson(res, 200, saved));
    const res = await handleEverydayTool(deps, 'set_feature_status', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: saved.id },
      body: { to: 'done', tracks: 'finish', completionDate: '2026-02-13' }
    });
    expect(getText(res).split('\n')).toEqual([
      'F-19 | done | 7 tracks done | completionDate: 2026-02-13',
      'warning: Rollout starts before QA finishes if QA slips past 12 Feb.'
    ]);
  });

  it('MC_AC31_S04_save_update_shows_changed_fields_warnings_and_redacts_secrets', async () => {
    const key = makeValidKey();
    const updated = {
      ...tasksFixture.items[0]!,
      dueDate: '2026-02-25',
      name: `Updated ${key}`,
      warnings: [{ code: 'past_release', text: 'Task due date is after release 1.2 target.' }]
    };
    const deps = await makeDeps((_u, res) => sendJson(res, 200, updated));
    const res = await handleEverydayTool(deps, 'update_task', {
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, taskId: updated.id },
      body: { dueDate: '2026-02-25', name: `Updated ${key}` }
    });
    const text = getText(res);
    const lines = text.split('\n');
    expect(lines[0]).toBe('T-01 | open | dueDate: 2026-02-25 | name: Updated [REDACTED]');
    expect(lines[1]).toBe('warning: Task due date is after release 1.2 target.');
    expect(text).not.toContain(key);
  });

  it('MC_AC31_S04_save_update_track_row_and_bulk_change_responses', async () => {
    const trackResp = {
      row: { trackId: 't-1', level: 'done', label: 'Done', person: { kind: 'person', id: IDS.personNora, code: null, name: 'Nora Lind' } },
      summary: { featurePercent: 100 },
      followUp: { kind: 'ready_to_finish', text: 'All required tracks are done.' }
    };
    const trackText = getText(createToolSuccess(trackResp, 200, [], 'short', 'updateFeatureTrackRow', { method: 'PATCH', body: { level: 'done' } }));
    expect(trackText.split('\n')).toEqual(['level: done', 'All required tracks are done.']);

    const deps = await makeDeps((_u, res) =>
      sendJson(res, 200, {
        results: [
          { id: '1', code: 'F-12', applied: true, errorCode: null, reason: null },
          { id: '2', code: 'F-14', applied: false, errorCode: 'reopen_one_by_one', reason: 'Done features must be reopened one by one.' }
        ]
      })
    );
    const bulkRes = await handleRunOperation(deps, {
      operationId: 'bulkUpdateFeatures',
      path: { id: IDS.wsNorthgate, projectId: IDS.projLumen },
      body: { ids: ['1', '2'] }
    });
    expect(getText(bulkRes).split('\n')).toEqual([
      '1 saved, 1 failed',
      'F-14 | reopen_one_by_one: Done features must be reopened one by one.'
    ]);
  });

  it('MC_AC31_S04_preview_lists_moved_items_warnings_questions_ids_choices_and_basedOnVersion', async () => {
    const deps = await makeDeps((_u, res) => sendJson(res, 200, changePreviewFixture));
    const args = { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: featureWithTracksFixture.id }, query: { dryRun: true }, body: { to: 'waiting' } };
    const res = await handleEverydayTool(deps, 'set_feature_status', args);
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toBeUndefined();
    const lines = getText(res).split('\n');
    const q = changePreviewFixture.questions[0]!;
    expect(lines).toEqual([
      'Preview: 3 moved, 1 status change, project finish 2026-04-30 -> 2026-05-04',
      'F-19 | start 2026-02-02 -> 2026-02-02 | finish 2026-02-13 -> 2026-02-16',
      'F-20 | start 2026-02-01 -> 2026-02-01 | finish 2026-02-12 -> 2026-02-18 | expected finish 2026-02-18 -> 2026-02-20',
      'F-22 | start 2026-02-16 -> 2026-02-18 | finish 2026-02-25 -> 2026-02-27',
      'status: F-22 ready -> waiting',
      'warning: F-22 is pinned to 18 Feb, before F-20 finishes on 20 Feb.',
      `question [${q.questionId}]: ${q.text} choices: move_next_working_day, keep_pin`,
      'basedOnVersion: 42 (send basedOnVersion and decisions to save)'
    ]);
    const fullRes = await handleEverydayTool(deps, 'set_feature_status', { ...args, detail: 'full' });
    expect(JSON.parse(getText(fullRes))).toEqual(changePreviewFixture);
  });

  it('MC_AC31_S04_error_includes_code_text_and_field_errors_in_full', async () => {
    const key = makeValidKey();
    const deps = await makeDeps((_u, res) =>
      sendJson(res, 422, {
        type: 'about:blank', title: 'Validation Error', status: 422, code: 'validation_error',
        detail: `One or more fields are invalid for ${key}.`,
        errors: [
          { field: 'name', code: 'empty', message: 'Name must not be empty.' },
          { field: 'length', code: 'out_of_range', message: 'Length must be at least 1 working day.' }
        ]
      }, 'application/problem+json')
    );
    const res = await handleEverydayTool(deps, 'update_feature', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: featureWithTracksFixture.id }, body: { name: '' } });
    expect(res.isError).toBe(true);
    const text = getText(res);
    expect(text).toContain('422 validation_error: Validation Error - One or more fields are invalid for [REDACTED].');
    expect(text).toContain('name: Name must not be empty. (empty)');
    expect(text).toContain('length: Length must be at least 1 working day. (out_of_range)');
    expect(text).not.toContain(key);
  });

  it('MC_AC31_S04_error_409_preview_stale_and_spec_changed_add_one_sentence_guidance', async () => {
    let call = 0;
    const deps = await makeDeps((_u, res) => {
      if (call++ === 0) {
        sendJson(res, 409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'preview_stale', detail: 'The schedule changed since the preview was made.' }, 'application/problem+json');
      } else {
        sendJson(res, 409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'spec_changed', detail: 'One or more spec fields changed since you loaded them.' }, 'application/problem+json');
      }
    });
    const staleRes = await handleEverydayTool(deps, 'set_feature_status', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: featureWithTracksFixture.id }, body: { to: 'done', basedOnVersion: 1 } });
    expect(staleRes.isError).toBe(true);
    expect(getText(staleRes)).toContain('409 preview_stale: Conflict');
    expect(getText(staleRes)).toContain('The schedule changed since the preview. Run the preview again with dryRun: true, then retry with the new basedOnVersion.');

    const specRes = await handleEverydayTool(deps, 'update_feature_spec', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: featureWithTracksFixture.id }, body: { goal: 'New goal' } });
    expect(specRes.isError).toBe(true);
    expect(getText(specRes)).toContain('409 spec_changed: Conflict');
    expect(getText(specRes)).toContain('Someone saved this spec in between. Read it again with get_feature_spec, then retry with the new version.');
  });

  it('MC_AC31_S04_annotations_preserved_on_everyday_tools', () => {
    const tools = buildEverydayTools(s04OperationsFixture.items);
    expect(tools.find((t) => t.name === 'get_feature')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(tools.find((t) => t.name === 'set_feature_status')?.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: false });
  });
});
