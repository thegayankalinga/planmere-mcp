// FR-10.13
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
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
export const PROJ_A1 = '01950000-0000-7000-8000-000000010001';
export const PROJ_A2 = '01950000-0000-7000-8000-000000010002';
export const PROJ_B1 = '01950000-0000-7000-8000-000000010003';

export interface RecordedReq {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
}

export function makeKey(suffix = 'n02t'): string {
  const payload = `pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ${suffix}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

export function getText(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === 'text' ? first.text : '';
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function makeUpNextItem(overrides: {
  id?: string;
  kind?: 'task' | 'track' | 'dependency' | 'answer';
  code?: string | null;
  title?: string;
  reason?: string;
  projectId?: string;
  projectCode?: string | null;
  projectName?: string;
  workspaceId?: string;
  workspaceName?: string;
} = {}): Record<string, unknown> {
  return {
    kind: overrides.kind ?? 'task',
    id: overrides.id ?? '01950000-0000-7000-8000-000000090001',
    workspace: {
      kind: 'workspace',
      id: overrides.workspaceId ?? WS_A.id,
      code: null,
      name: overrides.workspaceName ?? WS_A.name
    },
    project: {
      kind: 'project',
      id: overrides.projectId ?? PROJ_A1,
      code: overrides.projectCode === undefined ? 'MBA01' : overrides.projectCode,
      name: overrides.projectName ?? 'Mobile Banking App'
    },
    code: overrides.code === undefined ? 'T-12' : overrides.code,
    title: overrides.title ?? 'Provision production Apple Sign In service ID',
    rule: 'byDay',
    reason: overrides.reason ?? 'Last day to start is today.',
    late: false,
    critical: 'today',
    lastStartDate: '2026-10-08',
    dueDate: '2026-10-08',
    holdsCount: 0,
    needsAbout: null,
    needsAboutEstimate: null,
    steps: null,
    waitsFor: [],
    task: null,
    track: null,
    dependency: null,
    answer: null
  };
}

export function makeUpNextResponse(overrides: {
  items?: readonly Record<string, unknown>[];
  nextCursor?: string | null;
  totalCount?: number;
  waitingCount?: number;
} = {}): Record<string, unknown> {
  const items = overrides.items ?? [];
  return {
    items,
    nextCursor: overrides.nextCursor ?? null,
    totalCount: overrides.totalCount ?? items.length,
    criticalCount: 0,
    waitingCount: overrides.waitingCount ?? 0,
    notTodayCount: 0,
    putFirst: [],
    doneToday: { mine: 0, byAgents: 0 },
    asOf: '2026-10-08T09:00:00Z'
  };
}

export async function startFakeN02Api(
  servers: Server[],
  opts: {
    includeUpNext?: boolean;
    duplicateProject?: boolean;
    onUpNext?: (query: Record<string, string>) => { status: number; body: unknown };
  } = {}
) {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  const upNext = opts.includeUpNext === false ? undefined : loadContractOp('getMyUpNext');
  const ops: McpOperationsResponse = {
    contractVersion: '0.73.1',
    items: [...base, ...(activity ? [activity] : []), ...(upNext ? [upNext] : [])]
  };
  const requests: RecordedReq[] = [];
  const key = makeKey();

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/mcp/v1/operations') {
      sendJson(res, 200, ops);
      return;
    }
    const query: Record<string, string> = {};
    for (const [k, v] of url.searchParams.entries()) query[k] = v;
    requests.push({ method: req.method ?? 'GET', path: url.pathname, query });

    if (url.pathname === '/mcp/v1/me/workspaces') {
      sendJson(res, 200, { items: opts.duplicateProject ? [WS_A, WS_B] : [WS_A] });
      return;
    }
    if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
      sendJson(res, 200, {
        items: [
          { id: PROJ_A1, code: 'MBA01', name: 'Mobile Banking App', status: 'active' },
          { id: PROJ_A2, code: 'PAY02', name: 'Payments Core', status: 'active' }
        ]
      });
      return;
    }
    if (url.pathname === `/mcp/v1/workspaces/${WS_B.id}/projects`) {
      sendJson(res, 200, {
        items: opts.duplicateProject
          ? [{ id: PROJ_B1, code: 'MBA01', name: 'Mobile Banking Mirror', status: 'active' }]
          : []
      });
      return;
    }
    if (url.pathname === '/mcp/v1/me/up-next') {
      const reply = opts.onUpNext ? opts.onUpNext(query) : { status: 200, body: makeUpNextResponse() };
      sendJson(res, reply.status, reply.body);
      return;
    }
    sendJson(res, 404, { code: 'not_found', title: 'Not found', status: 404 });
  });

  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  servers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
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
    key: settings.mcpKey,
    requests
  };
}
