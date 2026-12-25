// FR-10.13, FR-10.9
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
import type { EverydayToolDeps } from '../../src/tools/everyday.js';
import { PendingTaskGroupStore } from '../../src/tools/create-task-group-store.js';
import { loadContractEverydayOps, loadContractOp } from './contract-tools.js';

export const WS_A = { id: '01950000-0000-7000-8000-00000000a001', name: 'Northgate Studio', status: 'active' };
export const PROJ_A1 = '01950000-0000-7000-8000-000000010001';
export const PROJ_A2 = '01950000-0000-7000-8000-000000010002';
export const GROUP_30 = '01950000-0000-7000-8000-000000030030';

export interface RecordedReq {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export function makeKey(suffix = 'n04a'): string {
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

export function makeTaskItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: GROUP_30,
    code: 'T-30',
    kind: 'normal',
    name: 'Release Apple Sign In',
    status: 'open',
    notes: null,
    private: false,
    blocks: false,
    ...overrides
  };
}

export interface FakeN04ApiOptions {
  readonly includeCreateTaskGroup?: boolean;
  readonly keySuffix?: string;
  readonly pendingTaskGroups?: PendingTaskGroupStore;
  readonly onCreateTaskGroup?: (
    body: Record<string, unknown>,
    projectId: string,
    res: ServerResponse
  ) => { status: number; body: unknown } | 'destroy';
  readonly onGetTask?: () => { status: number; body: unknown };
  readonly onCompleteTask?: (body: unknown) => { status: number; body: unknown };
}

export async function startFakeN04Api(servers: Server[], opts: FakeN04ApiOptions = {}) {
  const base = loadContractEverydayOps();
  const activity = loadContractOp('listProjectActivity');
  const upNext = loadContractOp('getMyUpNext');
  const tickOp = loadContractOp('tickTaskStep');
  const createGroupOp =
    opts.includeCreateTaskGroup === false ? undefined : loadContractOp('createTaskGroup');
  const ops: McpOperationsResponse = {
    contractVersion: '0.73.1',
    items: [
      ...base,
      ...(activity ? [activity] : []),
      ...(upNext ? [upNext] : []),
      ...(tickOp ? [tickOp] : []),
      ...(createGroupOp ? [createGroupOp] : [])
    ]
  };
  const requests: RecordedReq[] = [];
  const key = makeKey(opts.keySuffix ?? 'n04a');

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
          items: [
            { id: PROJ_A1, code: 'MBA01', name: 'Mobile Banking App', status: 'active' },
            { id: PROJ_A2, code: 'WEB02', name: 'Web Portal', status: 'active' }
          ]
        });
        return;
      }

      const groupMatch = /^\/mcp\/v1\/workspaces\/([^/]+)\/projects\/([^/]+)\/tasks\/groups$/.exec(
        url.pathname
      );
      if (req.method === 'POST' && groupMatch) {
        const projectId = groupMatch[2]!;
        const bodyObj = (parsedBody && typeof parsedBody === 'object' ? parsedBody : {}) as Record<
          string,
          unknown
        >;
        if (opts.onCreateTaskGroup) {
          const reply = opts.onCreateTaskGroup(bodyObj, projectId, res);
          if (reply === 'destroy') {
            req.socket.destroy();
            return;
          }
          sendJson(res, reply.status, reply.body);
          return;
        }
        const childInputs = Array.isArray(bodyObj.tasks)
          ? (bodyObj.tasks as Array<Record<string, unknown>>)
          : [];
        const groupTask = makeTaskItem({
          id: bodyObj.id,
          code: 'T-30',
          name: bodyObj.name,
          notes: bodyObj.notes ?? null,
          private: bodyObj.private === true,
          group: { inOrder: bodyObj.inOrder === true, total: childInputs.length, done: 0 }
        });
        const children = childInputs.map((child, idx) =>
          makeTaskItem({
            id: child.id,
            code: `T-${31 + idx}`,
            name: child.name,
            notes: child.notes ?? null,
            dueDate: child.dueDate ?? null,
            needsAbout: child.needsAbout ?? null
          })
        );
        sendJson(res, 201, { group: groupTask, tasks: children });
        return;
      }

      if (
        req.method === 'GET' &&
        (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/${GROUP_30}` ||
          url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/T-30`)
      ) {
        const reply = opts.onGetTask ? opts.onGetTask() : { status: 200, body: makeTaskItem() };
        sendJson(res, reply.status, reply.body);
        return;
      }

      if (
        req.method === 'POST' &&
        url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}/tasks/${GROUP_30}/done`
      ) {
        const reply = opts.onCompleteTask
          ? opts.onCompleteTask(parsedBody)
          : { status: 200, body: makeTaskItem({ status: 'done' }) };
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
  const host = `http://127.0.0.1:${addr.port}`;
  const pendingTaskGroups = opts.pendingTaskGroups ?? new PendingTaskGroupStore();

  const makeDeps = async (keyOverride?: string): Promise<{ deps: EverydayToolDeps; key: string }> => {
    const k = keyOverride ?? key;
    const settings = readSettings(
      { PLANMERE_MCP_KEY: k, PLANMERE_MCP_HOST: host },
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
        pendingTaskGroups,
        secrets: [settings.mcpKey]
      },
      key: settings.mcpKey
    };
  };

  const initial = await makeDeps(key);
  return { ...initial, requests, makeDeps, pendingTaskGroups };
}
