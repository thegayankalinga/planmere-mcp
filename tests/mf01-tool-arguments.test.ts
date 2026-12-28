// FR-4.5, FR-10.6
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationSummary
} from '../src/operations/list.js';
import { readSettings } from '../src/settings.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { handleRunOperation } from '../src/tools/run.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import { FEAT_38, PROJ_PPH01, TASK_09, WS_A, getText, makeKey, sendJson } from './helpers/s05-api.js';

const TRACK_ID = '01950000-0000-7000-8000-000000040001';
const TRACK_ID_OTHER = '01950000-0000-7000-8000-000000040002';
const SAMPLE_UUID = '01950000-0000-7000-8000-000000099999';

interface ApiReq {
  readonly method: string;
  readonly path: string;
}

function makeFakeValue(schema: unknown, keyName?: string): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return 'sample';
  }
  const node = schema as Record<string, unknown>;
  if (node.const !== undefined) return node.const;
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const nonNull = node.enum.find((v) => v !== null);
    return nonNull !== undefined ? nonNull : node.enum[0];
  }
  const branches = Array.isArray(node.oneOf)
    ? node.oneOf
    : Array.isArray(node.anyOf)
      ? node.anyOf
      : undefined;
  if (branches && branches.length > 0) {
    const nonNull = branches.find(
      (b) => typeof b === 'object' && b !== null && (b as Record<string, unknown>).type !== 'null'
    );
    return makeFakeValue(nonNull ?? branches[0], keyName);
  }
  if (Array.isArray(node.allOf) && node.allOf.length > 0) {
    const merged: Record<string, unknown> = {};
    for (const part of node.allOf) {
      const val = makeFakeValue(part, keyName);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        Object.assign(merged, val);
      }
    }
    return merged;
  }

  const rawType = Array.isArray(node.type)
    ? node.type.find((t) => t !== 'null') ?? node.type[0]
    : node.type;

  if (rawType === 'object' || (rawType === undefined && node.properties !== undefined)) {
    const props = (node.properties ?? {}) as Record<string, unknown>;
    const required = Array.isArray(node.required)
      ? node.required.filter((r): r is string => typeof r === 'string')
      : [];
    const out: Record<string, unknown> = {};
    for (const reqKey of required) {
      out[reqKey] = makeFakeValue(props[reqKey], reqKey);
    }
    if (Object.keys(out).length === 0) {
      const firstKey = Object.keys(props)[0];
      if (firstKey !== undefined) {
        out[firstKey] = makeFakeValue(props[firstKey], firstKey);
      }
    }
    return out;
  }
  if (rawType === 'array') {
    const minItems = typeof node.minItems === 'number' ? node.minItems : 1;
    const count = Math.max(1, minItems);
    return Array.from({ length: count }, () => makeFakeValue(node.items));
  }
  if (rawType === 'integer' || rawType === 'number') {
    return typeof node.minimum === 'number' ? node.minimum : 1;
  }
  if (rawType === 'boolean') {
    return true;
  }
  if (node.format === 'uuid' || (keyName !== undefined && /(?:^id|Id)$/.test(keyName))) {
    return SAMPLE_UUID;
  }
  if (node.format === 'date' || (keyName !== undefined && /(?:Date|Start|End|On)$/.test(keyName))) {
    return '2026-05-01';
  }
  if (node.format === 'date-time') {
    return '2026-05-01T10:00:00Z';
  }
  return 'sample';
}

function pathMatchesTemplate(actualPath: string, template: string): boolean {
  const escaped = `/mcp${template}`
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\{[A-Za-z0-9_.-]+\\\}/g, '[^/]+');
  return new RegExp(`^${escaped}$`).test(actualPath);
}

describe('MF01 top-level path arguments and contract tool guard', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function startContractApi(ops: readonly McpOperationSummary[]) {
    const requests: ApiReq[] = [];
    const server = createServer((req, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
        const pathname = parsed.pathname;
        const method = req.method ?? 'GET';
        if (pathname === '/mcp/v1/operations') {
          sendJson(res, 200, { contractVersion: '0.71.0', items: ops });
          return;
        }
        requests.push({ method, path: pathname });
        if (method === 'GET' && pathname === '/mcp/v1/me/workspaces') {
          sendJson(res, 200, { items: [WS_A] });
          return;
        }
        if (method === 'GET' && pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
          sendJson(res, 200, {
            items: [{ id: PROJ_PPH01, code: 'PPH01', name: 'Phoenix', archived: false }]
          });
          return;
        }
        if (
          method === 'GET' &&
          pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/F-38`
        ) {
          sendJson(res, 200, { id: FEAT_38, code: 'F-38', name: 'Feature 38', status: 'inProgress' });
          return;
        }
        if (
          method === 'GET' &&
          pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/tasks/T-09`
        ) {
          sendJson(res, 200, { id: TASK_09, code: 'T-09', name: 'Task 9', status: 'open' });
          return;
        }
        sendJson(res, 200, { ok: true });
      });
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    const host = `http://127.0.0.1:${addr.port}`;
    const settings = readSettings(
      { PLANMERE_MCP_KEY: makeKey('mf01'), PLANMERE_MCP_HOST: host },
      { allowLocalhostHttp: true }
    );
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();
    return {
      requests,
      deps: {
        client,
        operationCache,
        detailCache: new Map<string, McpOperationDetail>(),
        secrets: [settings.mcpKey]
      }
    };
  }

  it('FR_4_5_update_feature_track_accepts_trackId_with_workspace_project_item_codes', async () => {
    const trackOp = loadContractOp('updateFeatureTrackRow');
    expect(trackOp).toBeDefined();
    const { deps, requests } = await startContractApi([trackOp!]);

    const res = await handleEverydayTool(deps, 'update_feature_track', {
      workspace: 'Northgate Studio',
      project: 'PPH01',
      item: 'F-38',
      trackId: TRACK_ID,
      body: { level: 'inProgress' }
    });
    expect(res.isError, getText(res)).toBeUndefined();
    expect(
      requests.some(
        (r) =>
          r.method === 'PATCH' &&
          r.path ===
            `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/${FEAT_38}/tracks/${TRACK_ID}`
      )
    ).toBe(true);
  });

  it('FR_4_5_same_path_value_on_top_and_in_path_is_accepted', async () => {
    const trackOp = loadContractOp('updateFeatureTrackRow');
    const { deps, requests } = await startContractApi([trackOp!]);

    const res = await handleEverydayTool(deps, 'update_feature_track', {
      workspace: 'Northgate Studio',
      project: 'PPH01',
      item: 'F-38',
      trackId: TRACK_ID,
      path: { trackId: TRACK_ID },
      body: { level: 'inProgress' }
    });
    expect(res.isError, getText(res)).toBeUndefined();
    expect(
      requests.some(
        (r) =>
          r.method === 'PATCH' &&
          r.path ===
            `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH01}/features/${FEAT_38}/tracks/${TRACK_ID}`
      )
    ).toBe(true);
  });

  it('FR_4_5_different_path_values_on_top_and_in_path_are_refused', async () => {
    const trackOp = loadContractOp('updateFeatureTrackRow');
    const { deps, requests } = await startContractApi([trackOp!]);

    const res = await handleEverydayTool(deps, 'update_feature_track', {
      workspace: 'Northgate Studio',
      project: 'PPH01',
      item: 'F-38',
      trackId: TRACK_ID,
      path: { trackId: TRACK_ID_OTHER },
      body: { level: 'inProgress' }
    });
    expect(res.isError).toBe(true);
    expect(getText(res)).toContain('trackId');
    expect(getText(res)).toContain('path.trackId');
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  it('FR_4_5_run_operation_does_not_lift_top_level_path_arguments', async () => {
    const trackOp = loadContractOp('updateFeatureTrackRow');
    const { deps, requests } = await startContractApi([trackOp!]);

    const res = await handleRunOperation(deps, {
      operationId: 'updateFeatureTrackRow',
      trackId: TRACK_ID,
      path: { id: WS_A.id, projectId: PROJ_PPH01, featureId: FEAT_38 },
      body: { level: 'inProgress' }
    });
    expect(res.isError).toBe(true);
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  it('FR_4_5_every_everyday_tool_accepts_the_arguments_it_names_and_fills_its_path', async () => {
    const ops = loadContractEverydayOps();
    const tools = buildEverydayTools(ops);
    const opByTool = new Map(
      ops.filter((op) => typeof op.tool === 'string').map((op) => [op.tool!, op])
    );
    const { deps, requests } = await startContractApi(ops);

    const failures: string[] = [];
    let checkedCount = 0;

    for (const tool of tools) {
      const op = opByTool.get(tool.name);
      if (!op) continue;
      checkedCount += 1;

      const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
      const args: Record<string, unknown> = {};

      if ('workspace' in props) args.workspace = 'Northgate Studio';
      if ('project' in props) args.project = 'PPH01';
      if ('item' in props) args.item = op.path.includes('{taskId}') ? 'T-09' : 'F-38';

      for (const reqKey of required) {
        if (args[reqKey] === undefined) {
          args[reqKey] = makeFakeValue(props[reqKey], reqKey);
        }
      }

      const beforeCount = requests.length;
      const res = await handleEverydayTool(deps, tool.name, args);
      if (res.isError) {
        failures.push(`${tool.name}: ${getText(res)}`);
        continue;
      }

      const sent = requests.slice(beforeCount);
      const matched = sent.some(
        (r) =>
          r.method === op.method &&
          !r.path.includes('{') &&
          !r.path.includes('}') &&
          pathMatchesTemplate(r.path, op.path)
      );
      if (!matched) {
        failures.push(
          `${tool.name}: no ${op.method} request matched ${op.path} (saw ${JSON.stringify(sent)})`
        );
      }
    }

    expect(checkedCount).toBeGreaterThan(20);
    expect(failures).toEqual([]);
  });
});
