// FR-10.8, MC-AC29
import { createServer, type Server, type ServerResponse } from 'node:http';
import { McpHttpClient } from '../../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../../src/operations/list.js';
import { IdResolverCache } from '../../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../../src/settings.js';
import { loadContractEverydayOps } from './contract-tools.js';

export const WS_A = { id: '01950000-0000-7000-8000-00000000a001', name: 'Northgate Studio', status: 'active' };
export const WS_B = { id: '01950000-0000-7000-8000-00000000b002', name: 'Harbor Labs', status: 'active' };
export const PROJ_PPH_A = '01950000-0000-7000-8000-000000010001';
export const PROJ_PPH_B = '01950000-0000-7000-8000-000000010002';
export const FEAT_38 = '01950000-0000-7000-8000-000000020038';

export interface SpecState {
  goal: string;
  criteria: string;
  requirements: string;
  references: Array<{ url: string; title: string | null }>;
  versions: { goal: number; criteria: number; requirements: number; references: number };
  criteriaTotal: number;
  criteriaMet: number;
  moduleProgress: Array<{ moduleId: string; name: string; total: number; met: number }>;
  updatedAt: string | null;
  updatedBy: { userId: string; displayName: string } | null;
}

export interface RecordedSpecReq {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

export function makeSpecKey(suffix = 'abcd'): string {
  const payload = `pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ${suffix}`;
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

export function makeSpecState(overrides: Partial<SpecState> = {}): SpecState {
  return {
    goal: 'Keep invoice downloads fast and reliable.',
    criteria: '- [ ] @Auth User can download PDF\n- [x] @Billing CSV export works',
    requirements: '## Overview\nInitial body.\n',
    references: [{ url: 'https://example.invalid/spec', title: 'Spec ref' }],
    versions: { goal: 1, criteria: 2, requirements: 5, references: 1 },
    criteriaTotal: 2,
    criteriaMet: 1,
    moduleProgress: [],
    updatedAt: '2026-12-24T10:00:00Z',
    updatedBy: { userId: '01950000-0000-7000-8000-000000000099', displayName: 'Devon Patel' },
    ...overrides
  };
}

export function getToolText(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === 'text' ? (first.text ?? '') : '';
}

function sendJson(res: ServerResponse, status: number, body: unknown, ct = 'application/json') {
  res.writeHead(status, { 'content-type': ct });
  res.end(JSON.stringify(body));
}

export interface FakeSpecApiOptions {
  readonly key?: string;
  readonly cfSecret?: string;
  readonly readOnly?: boolean;
  readonly duplicateProject?: boolean;
  readonly spec: SpecState;
  readonly onGetSpec?: (attempt: number, spec: SpecState) => SpecState | undefined;
  readonly onPutSpec?: (
    attempt: number,
    payload: Record<string, unknown>,
    spec: SpecState
  ) => { status: number; body: unknown; contentType?: string } | undefined;
}

export async function startFakeSpecEditApi(servers: Server[], opts: FakeSpecApiOptions) {
  const allOps = loadContractEverydayOps();
  const ops: McpOperationsResponse = {
    contractVersion: '0.71.0',
    items: opts.readOnly ? allOps.filter((op) => op.access === 'read') : allOps
  };
  const requests: RecordedSpecReq[] = [];
  let getSpecCount = 0;
  let putSpecCount = 0;
  let currentSpec: SpecState = structuredClone(opts.spec);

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
      requests.push({ method: req.method ?? 'GET', path: url.pathname, body });

      if (url.pathname === '/mcp/v1/me/workspaces') {
        sendJson(res, 200, { items: opts.duplicateProject ? [WS_A, WS_B] : [WS_A] });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_A.id}/projects`) {
        sendJson(res, 200, {
          items: [{ id: PROJ_PPH_A, code: 'PPH01', name: 'Alpha', status: 'active' }]
        });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${WS_B.id}/projects`) {
        sendJson(res, 200, {
          items: opts.duplicateProject
            ? [{ id: PROJ_PPH_B, code: 'PPH01', name: 'Beta', status: 'active' }]
            : []
        });
        return;
      }
      const featBaseA = `/mcp/v1/workspaces/${WS_A.id}/projects/${PROJ_PPH_A}/features`;
      const featBaseB = `/mcp/v1/workspaces/${WS_B.id}/projects/${PROJ_PPH_B}/features`;
      if (url.pathname === `${featBaseA}/F-38` || url.pathname === `${featBaseB}/F-38`) {
        sendJson(res, 200, { id: FEAT_38, code: 'F-38', name: 'Invoice downloads' });
        return;
      }
      if (
        (url.pathname === `${featBaseA}/${FEAT_38}/spec` ||
          url.pathname === `${featBaseB}/${FEAT_38}/spec`) &&
        req.method === 'GET'
      ) {
        getSpecCount += 1;
        const overridden = opts.onGetSpec?.(getSpecCount, currentSpec);
        if (overridden) currentSpec = overridden;
        sendJson(res, 200, currentSpec);
        return;
      }
      if (
        (url.pathname === `${featBaseA}/${FEAT_38}/spec` ||
          url.pathname === `${featBaseB}/${FEAT_38}/spec`) &&
        req.method === 'PUT'
      ) {
        putSpecCount += 1;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const custom = opts.onPutSpec?.(putSpecCount, parsed, currentSpec);
        if (custom) {
          sendJson(res, custom.status, custom.body, custom.contentType ?? 'application/json');
          return;
        }
        for (const part of ['goal', 'criteria', 'requirements'] as const) {
          const entry = parsed[part] as { text?: string; version?: number } | undefined;
          if (entry && typeof entry.text === 'string') {
            currentSpec[part] = entry.text;
            currentSpec.versions[part] += 1;
          }
        }
        sendJson(res, 200, currentSpec);
        return;
      }
      sendJson(res, 404, { code: 'not_found', title: 'Not Found', status: 404 });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  const key = opts.key ?? makeSpecKey();
  const env: Record<string, string> = {
    PLANMERE_MCP_KEY: key,
    PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}`
  };
  if (opts.cfSecret) {
    env.PLANMERE_CF_ACCESS_CLIENT_ID = 'cf-id-test';
    env.PLANMERE_CF_ACCESS_CLIENT_SECRET = opts.cfSecret;
  }
  const settings = readSettings(env, { allowLocalhostHttp: true });
  const client = new McpHttpClient(settings);
  const operationCache = new OperationListCache(client);
  await operationCache.load();
  const secrets = [settings.mcpKey, ...(settings.cfAccess ? [settings.cfAccess.clientSecret] : [])];
  return {
    deps: {
      client,
      operationCache,
      detailCache: new Map<string, McpOperationDetail>(),
      idCache: new IdResolverCache(),
      secrets
    },
    requests,
    getSpecState: () => currentSpec,
    getCounts: () => ({ gets: getSpecCount, puts: putSpecCount })
  };
}
