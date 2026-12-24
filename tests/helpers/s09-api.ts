// FR-10.9, FR-10.10, MC-AC30
import { createServer, type Server, type ServerResponse } from 'node:http';
import { McpHttpClient } from '../../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../../src/operations/list.js';
import { IdResolverCache } from '../../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../../src/settings.js';
import { loadContractEverydayOps, loadContractOp } from './contract-tools.js';

export const WS_A = { id: '01950000-0000-7000-8000-00000000a001', name: 'Northgate Studio', status: 'active' };
export const WS_B = { id: '01950000-0000-7000-8000-00000000b002', name: 'Harbor Labs', status: 'active' };
export const PROJ_PPH_A = '01950000-0000-7000-8000-000000010001';
export const PROJ_PPH_B = '01950000-0000-7000-8000-000000010002';
export const FEAT_19 = '01950000-0000-7000-8000-000000020019';
export const TASK_01 = '01950000-0000-7000-8000-000000030001';

export interface RecordedReq {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly query: Record<string, string>;
  readonly body: string;
}

export function makeKey(suffix = 'abcd'): string {
  const payload = `pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ${suffix}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

export function getToolText(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === 'text' ? (first.text ?? '') : '';
}

function sendJson(res: ServerResponse, status: number, body: unknown, ct = 'application/json') {
  res.writeHead(status, { 'content-type': ct });
  res.end(JSON.stringify(body));
}

export function buildAllS09Ops(readOnly = false) {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  const all = [...base, ...(activity ? [activity] : [])];
  return readOnly ? all.filter((op) => op.access === 'read') : all;
}

export interface FakeS09ApiOptions {
  readonly key?: string;
  readonly readOnly?: boolean;
  readonly duplicateProject?: boolean;
  readonly feature?: Record<string, unknown>;
  readonly task?: Record<string, unknown>;
  readonly onFinishFeature?: (body: Record<string, unknown>) => { status: number; body: unknown; contentType?: string };
  readonly onFinishTask?: (body: Record<string, unknown>) => { status: number; body: unknown; contentType?: string };
  readonly onListActivity?: (query: Record<string, string>) => { status: number; body: unknown; contentType?: string };
  readonly onGetFeature?: (idOrCode: string) => { status: number; body: unknown } | undefined;
  readonly onGetTask?: (idOrCode: string) => { status: number; body: unknown } | undefined;
}

export async function startFakeS09Api(servers: Server[], opts: FakeS09ApiOptions = {}) {
  const ops: McpOperationsResponse = {
    contractVersion: '0.71.0',
    items: buildAllS09Ops(opts.readOnly)
  };
  const requests: RecordedReq[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const body = Buffer.concat(chunks).toString('utf8');
      if (url.pathname === '/mcp/v1/operations') {
        sendJson(res, 200, ops);
        return;
      }
      const query: Record<string, string> = {};
      for (const [k, v] of url.searchParams.entries()) query[k] = v;
      requests.push({ method: req.method ?? 'GET', path: url.pathname, search: url.search, query, body });

      if (url.pathname === '/mcp/v1/me/workspaces') {
        sendJson(res, 200, { items: opts.duplicateProject ? [WS_A, WS_B] : [WS_A] });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        sendJson(res, 200, { items: [{ id: PROJ_PPH_A, code: 'PPH01', name: 'Alpha', status: 'active' }] });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_B.id}/projects`) {
        sendJson(res, 200, {
          items: opts.duplicateProject ? [{ id: PROJ_PPH_B, code: 'PPH01', name: 'Beta', status: 'active' }] : []
        });
        return;
      }

      const projBase = `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH_A}`;
      if (url.pathname.startsWith(`${projBase}/features/`) && req.method === 'GET') {
        const ref = decodeURIComponent(url.pathname.slice(`${projBase}/features/`.length));
        const custom = opts.onGetFeature?.(ref);
        if (custom) {
          sendJson(res, custom.status, custom.body);
          return;
        }
        if (opts.feature && (ref === 'F-19' || ref === FEAT_19 || ref === opts.feature.code || ref === opts.feature.id)) {
          sendJson(res, 200, opts.feature);
          return;
        }
        sendJson(res, 404, { code: 'not_found', title: 'Feature not found', status: 404 });
        return;
      }
      if (url.pathname === `${projBase}/features/${FEAT_19}/status` && req.method === 'POST') {
        const parsed = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
        const reply = opts.onFinishFeature
          ? opts.onFinishFeature(parsed)
          : { status: 200, body: { ...opts.feature, status: 'done' } };
        sendJson(res, reply.status, reply.body, reply.contentType ?? 'application/json');
        return;
      }
      if (url.pathname.startsWith(`${projBase}/tasks/`) && req.method === 'GET') {
        const ref = decodeURIComponent(url.pathname.slice(`${projBase}/tasks/`.length));
        const custom = opts.onGetTask?.(ref);
        if (custom) {
          sendJson(res, custom.status, custom.body);
          return;
        }
        if (opts.task && (ref === 'T-01' || ref === TASK_01 || ref === opts.task.code || ref === opts.task.id)) {
          sendJson(res, 200, opts.task);
          return;
        }
        sendJson(res, 404, { code: 'not_found', title: 'Task not found', status: 404 });
        return;
      }
      if (url.pathname === `${projBase}/tasks/${TASK_01}/done` && req.method === 'POST') {
        const parsed = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
        const reply = opts.onFinishTask
          ? opts.onFinishTask(parsed)
          : { status: 200, body: { ...opts.task, status: 'done', completionDate: parsed.completionDate ?? '2026-02-14' } };
        sendJson(res, reply.status, reply.body, reply.contentType ?? 'application/json');
        return;
      }
      if (url.pathname === `${projBase}/activity` && req.method === 'GET') {
        const reply = opts.onListActivity
          ? opts.onListActivity(query)
          : { status: 200, body: { items: [], nextCursor: null, keptDays: 90 } };
        sendJson(res, reply.status, reply.body, reply.contentType ?? 'application/json');
        return;
      }
      sendJson(res, 404, { code: 'not_found', title: 'Not Found', status: 404 });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  const key = opts.key ?? makeKey();
  const settings = readSettings(
    { PLANMERE_MCP_KEY: key, PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` },
    { allowLocalhostHttp: true }
  );
  const client = new McpHttpClient(settings);
  const operationCache = new OperationListCache(client);
  await operationCache.load();
  return {
    deps: {
      client,
      operationCache,
      detailCache: new Map<string, McpOperationDetail>(),
      idCache: new IdResolverCache(),
      secrets: [settings.mcpKey]
    },
    requests
  };
}
