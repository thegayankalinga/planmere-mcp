// FR-10.6, MC-AC28
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { IdResolverCache } from '../src/resolve/cache.js';
import { handleEverydayTool } from '../src/tools/everyday.js';
import { featureWithTracksFixture } from './fixtures/short-answers/data-detail.js';
import {
  FEAT_38, PROJ_F12, PROJ_PPH01, PROJ_PPH01_B, PROJ_PPH01_MOVED,
  UUIDV7_RE, WS_A, WS_B, getText, isLookupReq, makeKey, makeS05Deps, sendJson, startS05Api
} from './helpers/s05-api.js';

const CALLER_ID = '01950000-0000-7000-8000-000000099999';
const UUIDV7_FIND_RE = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

describe('S05 cache, retries, creates, schema, and redaction (8-14)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC28_08_project_code_that_looks_like_item_code_resolves_as_project', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_F12, code: 'F-12', name: 'Formula 12', archived: false }] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_F12}`) return sendJson(res, 200, { id: PROJ_F12, code: 'F-12', name: 'Formula 12', status: 'inProgress' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const res = await handleEverydayTool(deps, 'get_project', { project: 'F-12' });
    expect(res.isError).toBeUndefined();
    expect(getText(res)).toContain('Formula 12');
    expect(requests.some((r) => r.path.includes('/features/'))).toBe(false);
    expect(requests.some((r) => r.path.endsWith(`/projects/${PROJ_F12}`))).toBe(true);
  });

  it('MC_AC28_09_in_memory_cache_per_key_avoids_lookups_and_isolates_different_keys', async () => {
    const key1 = makeKey('aaa1');
    const key2 = makeKey('bbb2');
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [req.auth === `Bearer ${key1}` ? WS_A : WS_B] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix A', archived: false }] });
      if (req.path === `/mcp/v1/workspaces/${WS_B.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01_B, code: 'PPH01', name: 'Phoenix B', archived: false }] });
      if (req.method === 'GET' && req.path.endsWith('/features/F-38')) return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38' });
      if (req.method === 'PATCH') return sendJson(res, 200, { ...featureWithTracksFixture, id: FEAT_38, code: 'F-38', name: 'Updated' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });

    const sharedCache = new IdResolverCache();
    const deps1 = await makeS05Deps(host, { key: key1, idCache: sharedCache });
    const deps2 = await makeS05Deps(host, { key: key2, idCache: sharedCache });

    expect((await handleEverydayTool(deps1, 'update_feature', { project: 'PPH01', item: 'F-38', body: { name: '1' } })).isError).toBeUndefined();
    const afterFirst = requests.length;
    expect((await handleEverydayTool(deps1, 'update_feature', { project: 'PPH01', item: 'F-38', body: { name: '2' } })).isError).toBeUndefined();
    const secondCallReqs = requests.slice(afterFirst);
    expect(secondCallReqs.filter(isLookupReq)).toHaveLength(0);
    expect(secondCallReqs.filter((r) => r.method === 'GET' && r.path.includes('/features/'))).toHaveLength(0);

    const beforeKey2 = requests.length;
    expect((await handleEverydayTool(deps2, 'update_feature', { project: 'PPH01', item: 'F-38', body: { name: '3' } })).isError).toBeUndefined();
    const key2Reqs = requests.slice(beforeKey2);
    expect(key2Reqs.some((r) => r.path === '/mcp/v1/me/workspaces')).toBe(true);
    expect(key2Reqs.some((r) => r.method === 'PATCH' && r.path.includes(PROJ_PPH01_B))).toBe(true);
  });

  it('MC_AC28_10_stale_cached_id_404_evicts_relooks_retries_once_and_does_not_loop', async () => {
    let projectMoved = false;
    let alwaysMissing = false;
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: projectMoved ? PROJ_PPH01_MOVED : PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (!alwaysMissing && req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01_MOVED}`) return sendJson(res, 200, { id: PROJ_PPH01_MOVED, code: 'PPH01', name: 'Phoenix Moved', status: 'inProgress' });
      if (!projectMoved && req.path === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}`) return sendJson(res, 200, { id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix Old', status: 'inProgress' });
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    expect(getText(await handleEverydayTool(deps, 'get_project', { project: 'PPH01' }))).toContain('Phoenix Old');

    projectMoved = true;
    const afterMove = requests.length;
    const retried = await handleEverydayTool(deps, 'get_project', { project: 'PPH01' });
    expect(retried.isError).toBeUndefined();
    expect(getText(retried)).toContain('Phoenix Moved');
    expect(requests.slice(afterMove).some((r) => r.path.endsWith(`/projects/${PROJ_PPH01}`))).toBe(true);
    expect(requests.slice(afterMove).some((r) => r.path.endsWith(`/projects/${PROJ_PPH01_MOVED}`))).toBe(true);

    alwaysMissing = true;
    const beforeFail = requests.length;
    const failed = await handleEverydayTool(deps, 'get_project', { project: 'PPH01' });
    expect(failed.isError).toBe(true);
    expect(getText(failed)).toContain('404');
    expect(requests.slice(beforeFail).filter((r) => r.path.includes(`/projects/${PROJ_PPH01_MOVED}`)).length).toBeLessThanOrEqual(2);
  });

  it('MC_AC28_11_create_without_id_generates_uuidv7_and_preserves_caller_id', async () => {
    const receivedIds: string[] = [];
    const { host } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.method === 'POST') {
        const parsed = JSON.parse(req.body) as { id: string; name: string };
        receivedIds.push(parsed.id);
        return sendJson(res, 201, { id: parsed.id, code: 'F-99', name: parsed.name, status: 'backlog' });
      }
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    expect((await handleEverydayTool(deps, 'create_feature', { project: 'PPH01', body: { name: 'New feat' } })).isError).toBeUndefined();
    expect((await handleEverydayTool(deps, 'create_task', { project: 'PPH01', body: { name: 'New task' } })).isError).toBeUndefined();
    expect((await handleEverydayTool(deps, 'create_feature', { project: 'PPH01', body: { id: CALLER_ID, name: 'Keep ID' } })).isError).toBeUndefined();

    expect(receivedIds).toHaveLength(3);
    expect(receivedIds[0]).toMatch(UUIDV7_RE);
    expect(receivedIds[1]).toMatch(UUIDV7_RE);
    expect(receivedIds[0]).not.toBe(receivedIds[1]);
    expect(receivedIds[2]).toBe(CALLER_ID);
  });

  it('MC_AC28_12_unclear_create_failure_5xx_or_network_error_does_not_retry_and_names_uuidv7', async () => {
    let mode: '500' | 'network' = '500';
    let postCount = 0;
    const { host } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      if (req.method === 'POST') {
        postCount += 1;
        if (mode === '500') return sendJson(res, 500, { title: 'Server Error', status: 500, code: 'internal_error' }, 'application/problem+json');
        res.socket?.destroy();
        return;
      }
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const err500 = await handleEverydayTool(deps, 'create_feature', { project: 'PPH01', body: { name: 'May save' } });
    expect(err500.isError).toBe(true);
    expect(postCount).toBe(1);
    expect(getText(err500).match(UUIDV7_FIND_RE)?.[0]).toBeTruthy();

    mode = 'network';
    const errNet = await handleEverydayTool(deps, 'create_task', { project: 'PPH01', body: { name: 'Drop conn' } });
    expect(errNet.isError).toBe(true);
    expect(postCount).toBe(2);
    expect(getText(errNet).match(UUIDV7_FIND_RE)?.[0]).toBeTruthy();
  });

  it('MC_AC28_13_original_schema_check_runs_after_resolution_and_blocks_extra_or_invalid_fields', async () => {
    const { host, requests } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) return sendJson(res, 200, { items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] });
      return sendJson(res, 500, { title: 'Should not write', status: 500, code: 'unexpected' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host);

    const extraTop = await handleEverydayTool(deps, 'create_feature', { project: 'PPH01', body: { name: 'Bad' }, bogusField: true });
    expect(extraTop.isError).toBe(true);
    expect(getText(extraTop)).toMatch(/^Invalid input:/);
    expect(getText(extraTop)).toContain('bogusField');

    const badBody = await handleEverydayTool(deps, 'create_feature', { project: 'PPH01', body: { name: 'Bad', extraKey: 123 } });
    expect(badBody.isError).toBe(true);
    expect(getText(badBody)).toMatch(/^Invalid input:/);
    expect(getText(badBody)).toContain('extraKey');
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('MC_AC28_14_unknown_codes_return_clear_error_and_redact_mcp_key_and_cf_secret', async () => {
    const key = makeKey('sec9');
    const cfSecret = 'cf-super-secret-token-value-987654321';
    const { host } = await startS05Api(servers, (req, res) => {
      if (req.path === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (req.path === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        const q = (req.query.get('q') ?? '').toUpperCase();
        return sendJson(res, 200, { items: q.includes('PPH01') ? [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }] : [] });
      }
      if (req.path.includes('/features/F-404')) return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found', detail: `Missing for ${key} and ${cfSecret}` }, 'application/problem+json');
      return sendJson(res, 404, { title: 'Not Found', status: 404, code: 'not_found' }, 'application/problem+json');
    });
    const deps = await makeS05Deps(host, { key, cfSecret });

    const badProj = await handleEverydayTool(deps, 'get_project', { project: 'ZZZ99' });
    expect(badProj.isError).toBe(true);
    expect(getText(badProj)).toContain('ZZZ99');
    expect(getText(badProj)).not.toContain(key);
    expect(getText(badProj)).not.toContain(cfSecret);

    const badItem = await handleEverydayTool(deps, 'update_feature', { project: 'PPH01', item: 'F-404', body: { name: 'x' } });
    expect(badItem.isError).toBe(true);
    expect(getText(badItem)).toContain('404');
    expect(getText(badItem)).not.toContain(key);
    expect(getText(badItem)).not.toContain(cfSecret);
  });
});
