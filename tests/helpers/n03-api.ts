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
export const PROJ_A1 = '01950000-0000-7000-8000-000000010001';
export const TASK_31 = '01950000-0000-7000-8000-000000030031';

export interface RecordedReq {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export function makeKey(suffix = 'n03t'): string {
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

export function makeTaskItem(overrides: {
  id?: string;
  code?: string;
  name?: string;
  status?: string;
  notes?: string | null;
  steps?: { total: number; done: number } | null;
} = {}): Record<string, unknown> {
  return {
    id: overrides.id ?? TASK_31,
    code: overrides.code ?? 'T-31',
    kind: 'normal',
    name: overrides.name ?? 'Register business account',
    status: overrides.status ?? 'open',
    notes: overrides.notes === undefined ? '' : overrides.notes,
    steps: overrides.steps === undefined ? null : overrides.steps,
    private: false,
    blocks: false
  };
}

export async function startFakeN03Api(
  servers: Server[],
  opts: {
    includeTickStep?: boolean;
    onGetTask?: () => { status: number; body: unknown };
    onTickStep?: (body: unknown) => { status: number; body: unknown };
  } = {}
) {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  const upNext = loadContractOp('getMyUpNext');
  const tickOp = opts.includeTickStep === false ? undefined : loadContractOp('tickTaskStep');
  const ops: McpOperationsResponse = {
    contractVersion: '0.73.1',
    items: [
      ...base,
      ...(activity ? [activity] : []),
      ...(upNext ? [upNext] : []),
      ...(tickOp ? [tickOp] : [])
    ]
  };
  const requests: RecordedReq[] = [];
  const key = makeKey();

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/mcp/v1/operations') {
        sendJson(res, 200, ops);
        return;
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody: unknown = undefined;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody;
        }
      }
      requests.push({ method: req.method ?? 'GET', path: url.pathname, body: parsedBody });

      if (url.pathname === '/mcp/v1/me/workspaces') {
        sendJson(res, 200, { items: [WS_A] });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        sendJson(res, 200, {
          items: [{ id: PROJ_A1, code: 'MBA01', name: 'Mobile Banking App', status: 'active' }]
        });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks`) {
        sendJson(res, 200, {
          items: [makeTaskItem()],
          nextCursor: null
        });
        return;
      }
      if (
        url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/${TASK_31}` ||
        url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/T-31`
      ) {
        const reply = opts.onGetTask ? opts.onGetTask() : { status: 200, body: makeTaskItem() };
        sendJson(res, reply.status, reply.body);
        return;
      }
      if (
        req.method === 'POST' &&
        url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/${TASK_31}/steps/tick`
      ) {
        const reply = opts.onTickStep ? opts.onTickStep(parsedBody) : { status: 200, body: makeTaskItem() };
        sendJson(res, reply.status, reply.body);
        return;
      }
      sendJson(res, 404, { code: 'not_found', title: 'Not found', status: 404 });
    });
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
