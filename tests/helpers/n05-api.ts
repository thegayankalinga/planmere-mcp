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
import { PendingTaskGroupStore } from '../../src/tools/create-task-group-store.js';
import type { EverydayToolDeps } from '../../src/tools/everyday.js';
import { loadContractEverydayOps, loadContractOp } from './contract-tools.js';

const WS_A = { id: '01950000-0000-7000-8000-00000000a001', name: 'Northgate Studio', status: 'active' };
const PROJ_A1 = '01950000-0000-7000-8000-000000010001';

interface StoredTask {
  id: string;
  code: string;
  name: string;
  status: 'open' | 'done';
  notes: string;
  dueDate: string | null;
  needsAbout: string | null;
}

function makeKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZn05e';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function getText(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === 'text' ? first.text : '';
}

function countSteps(notes: string): { total: number; done: number } {
  let total = 0;
  let done = 0;
  for (const line of notes.split('\n')) {
    if (/^\s*- \[[ xX]\] /.test(line)) {
      total += 1;
      if (/^\s*- \[[xX]\] /.test(line)) done += 1;
    }
  }
  return { total, done };
}

function toTaskDto(task: StoredTask): Record<string, unknown> {
  return {
    id: task.id,
    code: task.code,
    kind: 'normal',
    name: task.name,
    status: task.status,
    notes: task.notes,
    dueDate: task.dueDate,
    needsAbout: task.needsAbout,
    steps: countSteps(task.notes),
    private: false,
    blocks: false
  };
}

export async function startGuideApi(servers: Server[]): Promise<{ readonly deps: EverydayToolDeps }> {
  const base = loadContractEverydayOps();
  const extraOps = ['listProjectActivity', 'getMyUpNext', 'tickTaskStep', 'createTaskGroup']
    .map((id) => loadContractOp(id))
    .filter((op): op is NonNullable<typeof op> => op !== undefined);
  const ops: McpOperationsResponse = { contractVersion: '0.73.1', items: [...base, ...extraOps] };

  let inOrder = false;
  let tasks: StoredTask[] = [];
  const baseProj = `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_A1}`;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};

      if (url.pathname === '/mcp/v1/operations') return sendJson(res, 200, ops);
      if (url.pathname === '/mcp/v1/me/workspaces') return sendJson(res, 200, { items: [WS_A] });
      if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        return sendJson(res, 200, {
          items: [{ id: PROJ_A1, code: 'MBA01', name: 'Mobile Banking App', status: 'active' }]
        });
      }
      if (req.method === 'POST' && url.pathname === `${baseProj}/tasks/groups`) {
        inOrder = body.inOrder === true;
        const childInputs = Array.isArray(body.tasks)
          ? (body.tasks as Array<Record<string, unknown>>)
          : [];
        tasks = childInputs.map((c, idx) => ({
          id: String(c.id),
          code: `T-${31 + idx}`,
          name: String(c.name),
          status: 'open',
          notes: typeof c.notes === 'string' ? c.notes : '',
          dueDate: typeof c.dueDate === 'string' ? c.dueDate : null,
          needsAbout: typeof c.needsAbout === 'string' ? c.needsAbout : null
        }));
        return sendJson(res, 201, {
          group: {
            id: String(body.id),
            code: 'T-30',
            kind: 'normal',
            name: String(body.name),
            status: 'open',
            notes: typeof body.notes === 'string' ? body.notes : null,
            private: body.private === true,
            blocks: false,
            group: { inOrder, total: tasks.length, done: 0 }
          },
          tasks: tasks.map(toTaskDto)
        });
      }
      if (req.method === 'GET' && url.pathname === '/mcp/v1/me/up-next') {
        const openTasks = tasks.filter((t) => t.status === 'open');
        const active = inOrder ? openTasks.slice(0, 1) : openTasks;
        const waitingCount = inOrder ? Math.max(0, openTasks.length - 1) : 0;
        const items = active.map((t) => ({
          kind: 'task',
          id: t.id,
          workspace: { kind: 'workspace', id: WS_A.id, code: null, name: WS_A.name },
          project: { kind: 'project', id: PROJ_A1, code: 'MBA01', name: 'Mobile Banking App' },
          code: t.code,
          title: t.name,
          rule: 'byDay',
          reason: 'Next in Release Apple Sign In.',
          late: false,
          critical: null,
          lastStartDate: null,
          dueDate: t.dueDate,
          holdsCount: 0,
          needsAbout: t.needsAbout,
          needsAboutEstimate: null,
          steps: countSteps(t.notes),
          waitsFor: [],
          task: null,
          track: null,
          dependency: null,
          answer: null
        }));
        return sendJson(res, 200, {
          items,
          nextCursor: null,
          totalCount: items.length,
          criticalCount: 0,
          waitingCount,
          notTodayCount: 0,
          putFirst: [],
          doneToday: { mine: tasks.filter((t) => t.status === 'done').length, byAgents: 0 },
          asOf: '2026-10-08T09:00:00Z'
        });
      }
      if (req.method === 'GET' && url.pathname === `${baseProj}/tasks`) {
        return sendJson(res, 200, { items: tasks.map(toTaskDto), nextCursor: null });
      }
      const getTaskMatch = new RegExp(`^${baseProj}/tasks/([^/]+)$`).exec(url.pathname);
      if (req.method === 'GET' && getTaskMatch) {
        const found = tasks.find((t) => t.id === getTaskMatch[1] || t.code === getTaskMatch[1]);
        if (found) return sendJson(res, 200, toTaskDto(found));
      }
      const tickMatch = new RegExp(`^${baseProj}/tasks/([^/]+)/steps/tick$`).exec(url.pathname);
      if (req.method === 'POST' && tickMatch) {
        const found = tasks.find((t) => t.id === tickMatch[1]);
        if (found) {
          const lines = found.notes.split('\n');
          const idx = Number(body.line) - 1;
          lines[idx] = body.checked
            ? lines[idx]!.replace('- [ ] ', '- [x] ')
            : lines[idx]!.replace('- [x] ', '- [ ] ');
          found.notes = lines.join('\n');
          return sendJson(res, 200, toTaskDto(found));
        }
      }
      const doneMatch = new RegExp(`^${baseProj}/tasks/([^/]+)/done$`).exec(url.pathname);
      if (req.method === 'POST' && doneMatch) {
        const found = tasks.find((t) => t.id === doneMatch[1]);
        if (found) {
          found.status = 'done';
          return sendJson(res, 200, toTaskDto(found));
        }
      }
      sendJson(res, 404, { code: 'not_found', title: 'Not Found', status: 404 });
    });
  });

  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  servers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  const key = makeKey();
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
      pendingTaskGroups: new PendingTaskGroupStore(),
      secrets: [settings.mcpKey]
    }
  };
}
