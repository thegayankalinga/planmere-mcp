// FR-10.7, FR-10.10, MC-AC33, MC-AC34
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import {
  OperationListCache,
  type McpOperationDetail,
  type McpOperationsResponse
} from '../src/operations/list.js';
import { IdResolverCache } from '../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { handleChangeSpecPart } from '../src/tools/change-spec-part.js';
import { handleEverydayTool, type EverydayToolDeps } from '../src/tools/everyday.js';
import { handleFinish } from '../src/tools/finish.js';
import { handleWhatChanged } from '../src/tools/what-changed.js';
import { JOB_BUDGETS } from './fixtures/short-answers/budgets.js';
import {
  activityFixture,
  featureSpecFixture,
  featureWithTracksFixture
} from './fixtures/short-answers/data-detail.js';
import {
  IDS,
  planFeaturesFixture,
  projectsNorthgateFixture,
  tasksFixture,
  workspacesFixture
} from './fixtures/short-answers/data-items.js';
import { answerChars } from './helpers/answer-size.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';

function makeKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZu03t';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function getText(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === 'text' ? first.text : '';
}

function callSize(tool: string, args: Record<string, unknown>, result: CallToolResult): number {
  const queryLen = JSON.stringify({ tool, arguments: args }).length;
  return queryLen + answerChars(result);
}

interface JobsApiHarness {
  readonly deps: EverydayToolDeps;
  readonly getSpecText: () => string;
}

async function startJobsApi(servers: Server[]): Promise<JobsApiHarness> {
  const baseOps = loadContractEverydayOps();
  const activityOp = loadContractOp('listProjectActivity');
  const ops: McpOperationsResponse = {
    contractVersion: '0.71.0',
    items: [...baseOps, ...(activityOp ? [activityOp] : [])]
  };
  let specState = structuredClone(featureSpecFixture);
  let featureState = structuredClone(featureWithTracksFixture);
  const baseProj = `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects/${IDS.projLumen}`;
  const f19Id = featureState.id;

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
      if (url.pathname === '/mcp/v1/me/workspaces') {
        sendJson(res, 200, { items: [workspacesFixture.items[0]] });
        return;
      }
      if (url.pathname === `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects`) {
        sendJson(res, 200, projectsNorthgateFixture);
        return;
      }
      if (url.pathname === `${baseProj}/features` && req.method === 'GET') {
        sendJson(res, 200, planFeaturesFixture);
        return;
      }
      if (url.pathname === `${baseProj}/tasks` && req.method === 'GET') {
        sendJson(res, 200, tasksFixture);
        return;
      }
      if (
        (url.pathname === `${baseProj}/features/F-19` || url.pathname === `${baseProj}/features/${f19Id}`) &&
        req.method === 'GET'
      ) {
        sendJson(res, 200, featureState);
        return;
      }
      if (url.pathname === `${baseProj}/features/${f19Id}/spec` && req.method === 'GET') {
        sendJson(res, 200, specState);
        return;
      }
      if (url.pathname === `${baseProj}/features/${f19Id}/spec` && req.method === 'PUT') {
        const parsed = JSON.parse(body) as Record<string, { text?: string } | undefined>;
        const reqUpdate = parsed.requirements;
        if (reqUpdate && typeof reqUpdate.text === 'string') {
          specState = {
            ...specState,
            requirements: reqUpdate.text,
            versions: { ...specState.versions, requirements: specState.versions.requirements + 1 }
          };
        }
        sendJson(res, 200, specState);
        return;
      }
      if (url.pathname === `${baseProj}/features/${f19Id}/status` && req.method === 'POST') {
        featureState = {
          ...featureState,
          status: 'done',
          tracksSummary: featureState.tracksSummary.map((t) => ({ ...t, level: 'done' }))
        };
        sendJson(res, 200, featureState);
        return;
      }
      if (url.pathname === `${baseProj}/activity` && req.method === 'GET') {
        sendJson(res, 200, activityFixture);
        return;
      }
      sendJson(res, 404, { code: 'not_found', title: 'Not Found', status: 404 });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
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
      secrets: [settings.mcpKey]
    },
    getSpecText: () => specState.requirements
  };
}

describe('U03 three-jobs budgets (MC-AC34)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('MC_AC34_three_jobs_fit_budgets_and_beat_files', async () => {
    const api = await startJobsApi(servers);

    const fArgs = { project: 'LMN01' };
    const tArgs = { project: 'LMN01' };
    const fRes = await handleEverydayTool(api.deps, 'list_features', fArgs);
    const tRes = await handleEverydayTool(api.deps, 'list_tasks', tArgs);
    expect(fRes.isError).not.toBe(true);
    expect(tRes.isError).not.toBe(true);
    const job1 = callSize('list_features', fArgs, fRes) + callSize('list_tasks', tArgs, tRes);

    const findArgs = { project: 'LMN01', item: 'F-19', find: 'UNIQUE_SPEC_LINE' };
    const oldLine = 'UNIQUE_SPEC_LINE: Retain downloadable PDF links for 7 years from issue date.';
    const newLine = 'UNIQUE_SPEC_LINE: Retain downloadable PDF links for 5 years from issue date.';
    const editArgs = {
      project: 'LMN01',
      item: 'F-19',
      part: 'requirements',
      old: oldLine,
      new: newLine
    };
    const findRes = await handleEverydayTool(api.deps, 'get_feature_spec', findArgs);
    expect(findRes.isError).not.toBe(true);
    expect(getText(findRes)).toContain(oldLine);
    expect(getText(findRes)).toContain('F-19 | inProgress | Self-service invoice downloads');
    const editRes = await handleChangeSpecPart(api.deps, editArgs);
    expect(editRes.isError).not.toBe(true);
    expect(api.getSpecText()).toContain(newLine);
    expect(api.getSpecText()).not.toContain(oldLine);
    const job2 =
      callSize('get_feature_spec', findArgs, findRes) +
      callSize('change_spec_part', editArgs, editRes);

    const finishArgs = { project: 'LMN01', item: 'F-19' };
    const wcArgs = { project: 'LMN01', since: 1 };
    const finishRes = await handleFinish(api.deps, finishArgs);
    const wcRes = await handleWhatChanged(api.deps, wcArgs);
    expect(finishRes.isError).not.toBe(true);
    expect(wcRes.isError).not.toBe(true);
    const job3 =
      callSize('finish', finishArgs, finishRes) +
      callSize('what_changed', wcArgs, wcRes);

    const total = job1 + job2 + job3;
    expect(job1).toBeLessThanOrEqual(JOB_BUDGETS.job1Open);
    expect(job2).toBeLessThanOrEqual(JOB_BUDGETS.job2ReadAndEditSpec);
    expect(job3).toBeLessThanOrEqual(JOB_BUDGETS.job3FinishAndWhatChanged);
    expect(total).toBeLessThanOrEqual(JOB_BUDGETS.total);
    expect(total).toBeLessThanOrEqual(JOB_BUDGETS.filesTotal);
  });
});
