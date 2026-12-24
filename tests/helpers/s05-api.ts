// FR-10.6, MC-AC28
import { createServer, type Server, type ServerResponse } from 'node:http';
import { McpHttpClient } from '../../src/http/client.js';
import { OperationListCache, type McpOperationDetail, type McpOperationsResponse } from '../../src/operations/list.js';
import type { IdResolverCache } from '../../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../../src/settings.js';

export const WS_A = { id: '01950000-0000-7000-8000-00000000a001', name: 'Northgate Studio', status: 'active' };
export const WS_B = { id: '01950000-0000-7000-8000-00000000b002', name: 'Harbor Labs', status: 'active' };
export const WS_OFF = { id: '01950000-0000-7000-8000-00000000c003', name: 'Locked Corp', status: 'active' };

export const PROJ_PPH01 = '01950000-0000-7000-8000-000000010001';
export const PROJ_PPH01_B = '01950000-0000-7000-8000-000000010002';
export const PROJ_PPH01_MOVED = '01950000-0000-7000-8000-000000010003';
export const PROJ_ARCHIVED = '01950000-0000-7000-8000-000000010004';
export const PROJ_F12 = '01950000-0000-7000-8000-000000010005';
export const FEAT_38 = '01950000-0000-7000-8000-000000020038';
export const FEAT_12 = '01950000-0000-7000-8000-000000020012';
export const TASK_09 = '01950000-0000-7000-8000-000000030009';

export const UUIDV7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const itemSchema = (idKey: string, hasBody = false) => ({
  type: 'object',
  required: hasBody ? ['path', 'body'] : ['path'],
  properties: {
    path: {
      type: 'object',
      required: ['id', 'projectId', idKey],
      properties: { id: { type: 'string' }, projectId: { type: 'string' }, [idKey]: { type: 'string' } },
      additionalProperties: false
    },
    query: { type: 'object' },
    ...(hasBody ? { body: { type: 'object', additionalProperties: true } } : {})
  },
  additionalProperties: false
});

const projectSchema = {
  type: 'object',
  required: ['path'],
  properties: {
    path: {
      type: 'object',
      required: ['id', 'projectId'],
      properties: { id: { type: 'string' }, projectId: { type: 'string' } },
      additionalProperties: false
    },
    query: { type: 'object' }
  },
  additionalProperties: false
};

const createSchema = (extraRequired: string[]) => ({
  type: 'object',
  required: ['path', 'body'],
  properties: {
    path: {
      type: 'object',
      required: ['id', 'projectId'],
      properties: { id: { type: 'string' }, projectId: { type: 'string' } },
      additionalProperties: false
    },
    body: {
      type: 'object',
      required: ['id', ...extraRequired],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', minLength: 1 },
        length: { type: 'integer', minimum: 1 }
      },
      additionalProperties: false
    }
  },
  additionalProperties: false
});

const makeOp = (
  operationId: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  tool: string | null,
  inputSchema: Record<string, unknown>
) => ({
  operationId, method, path, summary: operationId, tags: [],
  access: method === 'GET' ? ('read' as const) : ('write' as const),
  destructive: false, tool, inputSchema
});

export const s05Operations: McpOperationsResponse = {
  contractVersion: '0.71.0',
  items: [
    makeOp('getMyWorkspaces', 'GET', '/v1/me/workspaces', 'list_workspaces', { type: 'object', properties: {}, additionalProperties: false }),
    makeOp('listProjects', 'GET', '/v1/workspaces/{id}/projects', 'list_projects', {
      type: 'object', required: ['path'],
      properties: { path: { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false }, query: { type: 'object' } },
      additionalProperties: false
    }),
    makeOp('getProject', 'GET', '/v1/workspaces/{id}/projects/{projectId}', 'get_project', projectSchema),
    makeOp('getFeature', 'GET', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}', 'get_feature', itemSchema('featureId')),
    makeOp('getProjectTask', 'GET', '/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}', 'get_task', itemSchema('taskId')),
    makeOp('updateFeature', 'PATCH', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}', 'update_feature', itemSchema('featureId', true)),
    makeOp('changeFeatureStatus', 'POST', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}/status', 'set_feature_status', itemSchema('featureId', true)),
    makeOp('completeProjectTask', 'POST', '/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/complete', 'complete_task', itemSchema('taskId')),
    makeOp('createFeature', 'POST', '/v1/workspaces/{id}/projects/{projectId}/features', 'create_feature', createSchema(['name'])),
    makeOp('createProjectTask', 'POST', '/v1/workspaces/{id}/projects/{projectId}/tasks', 'create_task', createSchema(['name'])),
    makeOp('archiveFeature', 'POST', '/v1/workspaces/{id}/projects/{projectId}/features/{featureId}/archive', null, itemSchema('featureId')),
    makeOp('reopenProjectTask', 'POST', '/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/reopen', null, itemSchema('taskId'))
  ]
};

export interface RecordedReq {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: string;
  readonly auth: string;
}

export const makeKey = (suffix = 'abcd'): string => {
  const payload = `pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ${suffix}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
};

export const getText = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content[0]?.type === 'text' ? (r.content[0].text ?? '') : '';

export const sendJson = (res: ServerResponse, status: number, body: unknown, contentType = 'application/json') => {
  res.writeHead(status, { 'content-type': contentType });
  res.end(JSON.stringify(body));
};

export const isLookupReq = (r: RecordedReq): boolean =>
  r.method === 'GET' && (r.path === '/mcp/v1/me/workspaces' || r.path.endsWith('/projects'));

export async function startS05Api(
  servers: Server[],
  handler: (req: RecordedReq, res: ServerResponse) => void
): Promise<{ host: string; requests: RecordedReq[] }> {
  const requests: RecordedReq[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawUrl = req.url ?? '/';
      const parsed = new URL(rawUrl, 'http://127.0.0.1');
      const entry: RecordedReq = {
        method: req.method ?? 'GET', url: rawUrl, path: parsed.pathname,
        query: parsed.searchParams, body: Buffer.concat(chunks).toString('utf8'),
        auth: req.headers.authorization ?? ''
      };
      if (entry.path === '/mcp/v1/operations') {
        sendJson(res, 200, s05Operations);
        return;
      }
      requests.push(entry);
      handler(entry, res);
    });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  servers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  return { host: `http://127.0.0.1:${addr.port}`, requests };
}

export async function makeS05Deps(
  host: string,
  opts?: { key?: string; cfSecret?: string; timeoutMs?: number; idCache?: IdResolverCache }
) {
  const env: Record<string, string> = { PLANMERE_MCP_KEY: opts?.key ?? makeKey('abcd'), PLANMERE_MCP_HOST: host };
  if (opts?.cfSecret) {
    env.PLANMERE_CF_ACCESS_CLIENT_ID = 'cf-client-id';
    env.PLANMERE_CF_ACCESS_CLIENT_SECRET = opts.cfSecret;
  }
  const settings = readSettings(env, { allowLocalhostHttp: true });
  const client = new McpHttpClient(settings, opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {});
  const operationCache = new OperationListCache(client);
  await operationCache.load();
  const secrets = [settings.mcpKey, ...(settings.cfAccess ? [settings.cfAccess.clientSecret] : [])];
  return {
    client, operationCache, detailCache: new Map<string, McpOperationDetail>(),
    ...(opts?.idCache ? { idCache: opts.idCache } : {}), secrets
  };
}
