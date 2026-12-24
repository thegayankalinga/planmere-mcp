// FR-10.6, MC-AC28
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { handleEverydayTool } from '../src/tools/everyday.js';
import { handleRunOperation } from '../src/tools/run.js';
import { featureWithTracksFixture } from './fixtures/short-answers/data-detail.js';
import { tasksFixture } from './fixtures/short-answers/data-items.js';
import {
  FEAT_12, FEAT_38, PROJ_ARCHIVED, PROJ_PPH01, PROJ_PPH01_B, TASK_09,
  WS_A, WS_B, WS_OFF, getText, makeS05Deps, sendJson, startS05Api
} from './helpers/s05-api.js';

describe('S05 codes instead of IDs (1-7)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC28_01_everyday_read_resolves_project_and_passes_normalized_item_code_directly', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/F-38`) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', name: 'SSO Login' });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/tasks/T-09`) return sendJson(res, 200, { ...tasksFixture.items[0]!, id: TASK_09, code: 'T-09', name: 'Check callback URL' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const featRes = await handleEverydayTool(deps, 'get_feature', { project: 'PPH01', item: 'f38' });
    expect(featRes.isError).toBeUndefined();
    expect(getText(featRes)).toContain('F-38 |');
    expect(getText(featRes)).toContain('SSO Login');

    const taskRes = await handleEverydayTool(deps, 'get_task', { project: 'PPH01', item: 'T-09' });
    expect(taskRes.isError).toBeUndefined();
    expect(getText(taskRes)).toContain('T-09 |');

    const paths = requests.map((r) => r.path);
    expect(paths.filter((p) => p.includes('/features/'))).toEqual([`/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/F-38`]);
    expect(paths.filter((p) => p.includes('/tasks/'))).toEqual([`/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/tasks/T-09`]);
  });

  it('MC_AC28_02_everyday_write_resolves_item_id_first_validates_original_schema_and_sends_uuid_path', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.method === 'GET' && req.path.endsWith('/features/F-38')) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38' });
      if (req.method === 'GET' && req.path.endsWith('/tasks/T-09')) return sendJson(res, 200, { ...tasksFixture.items[0]!, id: TASK_09, code: 'T-09' });
      if (req.method === 'PATCH' && req.path.endsWith(`/features/${FEAT_38}`)) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', name: 'Renamed' });
      if (req.method === 'POST' && req.path.endsWith(`/features/${FEAT_38}/status`)) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', status: 'ready' });
      if (req.method === 'POST' && req.path.endsWith(`/tasks/${TASK_09}/complete`)) return sendJson(res, 200, { ...tasksFixture.items[0]!, id: TASK_09, code: 'T-09', status: 'done' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    expect((await handleEverydayTool(deps, 'update_feature', { project: 'PPH01', item: 'F-38', body: { name: 'Renamed' } })).isError).toBeUndefined();
    expect((await handleEverydayTool(deps, 'set_feature_status', { project: 'PPH01', item: 'F-38', body: { to: 'ready' } })).isError).toBeUndefined();
    expect((await handleEverydayTool(deps, 'complete_task', { project: 'PPH01', item: 'T-09' })).isError).toBeUndefined();
    expect(requests.some((r) => r.method === 'PATCH' && r.path.endsWith(`/features/${FEAT_38}`))).toBe(true);
    expect(requests.some((r) => r.method === 'POST' && r.path.endsWith(`/features/${FEAT_38}/status`))).toBe(true);
    expect(requests.some((r) => r.method === 'POST' && r.path.endsWith(`/tasks/${TASK_09}/complete`))).toBe(true);
    expect(requests.some((r) => r.method !== 'GET' && (r.path.includes('F-38') || r.path.includes('T-09')))).toBe(false);
  });

  it('MC_AC28_03_run_operation_keeps_path_shape_resolves_codes_and_fills_workspace_id', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.method === 'GET' && req.path.endsWith('/features/F-38')) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38' });
      if (req.method === 'GET' && req.path.endsWith('/tasks/T-9')) return sendJson(res, 200, { ...tasksFixture.items[0]!, id: TASK_09, code: 'T-9' });
      if (req.method === 'POST' && req.path.endsWith(`/features/${FEAT_38}/archive`)) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', status: 'archived' });
      if (req.method === 'POST' && req.path.endsWith(`/tasks/${TASK_09}/reopen`)) return sendJson(res, 200, { ...tasksFixture.items[0]!, id: TASK_09, code: 'T-9', status: 'open' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    expect((await handleRunOperation(deps, { operationId: 'archiveFeature', path: { projectId: 'PPH01', featureId: 'F-38' } })).isError).toBeUndefined();
    expect((await handleRunOperation(deps, { operationId: 'reopenProjectTask', path: { projectId: 'pph01', taskId: 't9' } })).isError).toBeUndefined();
    expect(requests.some((r) => r.method === 'POST' && r.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/${FEAT_38}/archive`)).toBe(true);
    expect(requests.some((r) => r.method === 'POST' && r.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/tasks/${TASK_09}/reopen`)).toBe(true);
  });

  it('MC_AC28_04_normalization_handles_case_hyphens_and_combined_project_item_codes', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.method === 'GET' && req.path.endsWith('/features/F-12')) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_12, code: 'F-12', name: 'Normalized' });
      if (req.method === 'PATCH' && req.path.endsWith(`/features/${FEAT_12}`)) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_12, code: 'F-12', name: 'Updated' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    for (const variant of ['F12', 'F-12', 'f-12', 'f12']) {
      const r = await handleEverydayTool(deps, 'get_feature', { project: 'pph01', item: variant });
      expect(r.isError).toBeUndefined();
      expect(getText(r)).toContain('F-12 |');
    }
    expect((await handleEverydayTool(deps, 'update_feature', { item: 'PPH01-F12', body: { name: 'Updated' } })).isError).toBeUndefined();
    const combined2 = await handleEverydayTool(deps, 'get_feature', { project: 'pph01-f-12' });
    expect(combined2.isError).toBeUndefined();
    expect(getText(combined2)).toContain('F-12 |');
    expect(requests.filter((r) => r.method === 'GET' && r.path.includes('/features/')).every((r) => r.path.endsWith('/features/F-12'))).toBe(true);
    expect(requests.filter((r) => r.method === 'PATCH').every((r) => r.path.endsWith(`/features/${FEAT_12}`))).toBe(true);
  });

  it('MC_AC28_05_active_projects_searched_before_archived', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        const archived = req.query.get('archived') === 'true';
        const q = (req.query.get('q') ?? '').toUpperCase();
        if (!archived && q.includes('PPH01')) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Active Phoenix', archived: false }] });
        if (archived && q.includes('OLD01')) return sendJson(res, 200, { items: [{ id: PROJ_ARCHIVED, code: 'OLD01', name: 'Archived Old', archived: true }] });
        return sendJson(res, 200, { items: [] });
      }
      if (req.path.endsWith(`/projects/${PROJ_PPH01}`)) return sendJson(res, 200, { id: PROJ_PPH01, code: 'PPH01', name: 'Active Phoenix', status: 'inProgress' });
      if (req.path.endsWith(`/projects/${PROJ_ARCHIVED}`)) return sendJson(res, 200, { id: PROJ_ARCHIVED, code: 'OLD01', name: 'Archived Old', status: 'archived' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    expect((await handleEverydayTool(deps, 'get_project', { project: 'PPH01' })).isError).toBeUndefined();
    expect(requests.some((r) => r.query.get('archived') === 'true')).toBe(false);
    const archRes = await handleEverydayTool(deps, 'get_project', { project: 'OLD01' });
    expect(archRes.isError).toBeUndefined();
    expect(getText(archRes)).toContain('OLD01');
    expect(requests.some((r) => r.query.get('archived') === 'true')).toBe(true);
  });

  it('MC_AC28_06_duplicate_project_code_across_workspaces_aborts_names_both_and_workspace_resolves', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A, WS_B] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix A', archived: false }] });
      if (req.path === `/mcp/v1/workspaces/${WS_B.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01_B, code: 'PPH01', name: 'Phoenix B', archived: false }] });
      if (req.path === `/mcp/v1/workspaces/${WS_B.id}/projects/${PROJ_PPH01_B}/features/F-38`) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', name: 'Harbor F38' });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/F-38`) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', name: 'Northgate F38' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const dup = await handleEverydayTool(deps, 'get_feature', { project: 'PPH01', item: 'F-38' });
    expect(dup.isError).toBe(true);
    expect(getText(dup)).toContain('Northgate Studio');
    expect(getText(dup)).toContain('Harbor Labs');
    expect(requests.some((r) => r.path.includes('/features/'))).toBe(false);

    const byName = await handleEverydayTool(deps, 'get_feature', { workspace: 'harbor labs', project: 'PPH01', item: 'F-38' });
    expect(byName.isError).toBeUndefined();
    expect(getText(byName)).toContain('Harbor F38');

    const byId = await handleEverydayTool(deps, 'get_feature', { workspace: WS_A.id, project: 'PPH01', item: 'F-38' });
    expect(byId.isError).toBeUndefined();
    expect(getText(byId)).toContain('Northgate F38');
  });

  it('MC_AC28_07_workspace_with_mcp_disabled_403_is_skipped_and_noted', async () => {
    const { host } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_OFF, WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_OFF.id}/projects`) return sendJson(res, 403, { title: 'Forbidden', status: 403, code: 'mcp_disabled_for_workspace', detail: 'MCP is off.' }, 'application/problem+json');
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        const q = (req.query.get('q') ?? '').toUpperCase();
        return sendJson(res, 200, { items: q.includes('PPH01') ? [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] : [] });
      }
      if (req.path.endsWith(`/projects/${PROJ_PPH01}`)) return sendJson(res, 200, { id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', status: 'inProgress' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const found = await handleEverydayTool(deps, 'get_project', { project: 'PPH01' });
    expect(found.isError).toBeUndefined();
    expect(getText(found)).toContain('PPH01');
    expect(getText(found)).toContain('Locked Corp');

    const missing = await handleEverydayTool(deps, 'get_project', { project: 'NOPE99' });
    expect(missing.isError).toBe(true);
    expect(getText(missing)).toContain('Locked Corp');
  });
});
