// FR-10.7, MC-AC29, MC-AC31, MC-AC32
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { OperationListCache, type McpOperationDetail, type McpOperationsResponse } from '../src/operations/list.js';
import { IdResolverCache } from '../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { featureSpecFixture } from './fixtures/short-answers/data-detail.js';
import { IDS, projectsHarborlineFixture, projectsNorthgateFixture, workspacesFixture } from './fixtures/short-answers/data-items.js';
import { loadContractEverydayOps } from './helpers/contract-tools.js';

const FEAT_19_ID = '01950000-0010-7000-8000-000000000019';

function makeValidKey(): string {
  const payload = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd';
  return `${payload}${computeMcpKeyChecksum(payload)}`;
}

function getText(result: Awaited<ReturnType<typeof handleEverydayTool>>): string {
  expect(result.structuredContent).toBeUndefined();
  expect(result.content).toHaveLength(1);
  const first = result.content[0];
  expect(first?.type).toBe('text');
  return first?.type === 'text' ? first.text : '';
}

function extractOpsForTest(): McpOperationsResponse {
  const getSpec = loadContractEverydayOps().find((op) => op.operationId === 'getFeatureSpec');
  if (!getSpec) throw new Error('getFeatureSpec missing from contract');
  return { contractVersion: '0.71.0', items: [getSpec] };
}

describe('S07 read a part of a spec (FR-10.7)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function startFakeSpecApi(specBody: Record<string, unknown>, key = makeValidKey()) {
    const calls: string[] = [];
    const ops = extractOpsForTest();
    const base = `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects/${IDS.projLumen}/features`;
    const server = createServer((req, res) => {
      const rawUrl = req.url ?? '/';
      const url = new URL(rawUrl, 'http://127.0.0.1');
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/mcp/v1/operations') { res.writeHead(200); res.end(JSON.stringify(ops)); return; }
      calls.push(rawUrl);
      if (url.pathname === '/mcp/v1/me/workspaces') { res.writeHead(200); res.end(JSON.stringify(workspacesFixture)); return; }
      if (url.pathname === `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects`) { res.writeHead(200); res.end(JSON.stringify(projectsNorthgateFixture)); return; }
      if (url.pathname === `/mcp/v1/workspaces/${IDS.wsHarborline}/projects`) { res.writeHead(200); res.end(JSON.stringify(projectsHarborlineFixture)); return; }
      if (url.pathname === `${base}/F-19`) { res.writeHead(200); res.end(JSON.stringify({ id: FEAT_19_ID, code: 'F-19', name: 'Invoice downloads' })); return; }
      if (url.pathname === `${base}/${FEAT_19_ID}/spec`) { res.writeHead(200); res.end(JSON.stringify(specBody)); return; }
      res.writeHead(404);
      res.end(JSON.stringify({ code: 'not_found', message: `Unhandled ${url.pathname}` }));
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    const settings = readSettings({ PLANMERE_MCP_KEY: key, PLANMERE_MCP_HOST: `http://127.0.0.1:${addr.port}` }, { allowLocalhostHttp: true });
    const client = new McpHttpClient(settings);
    const operationCache = new OperationListCache(client);
    await operationCache.load();
    return {
      deps: { client, operationCache, detailCache: new Map<string, McpOperationDetail>(), idCache: new IdResolverCache(), secrets: [key] },
      calls
    };
  }

  it('MC_AC32_get_feature_spec_schema_adds_part_section_number_and_stays_in_budget', () => {
    const everyday = buildEverydayTools(loadContractEverydayOps());
    const specTool = everyday.find((t) => t.name === 'get_feature_spec');
    expect(specTool?.annotations?.readOnlyHint).toBe(true);
    expect(specTool?.annotations?.destructiveHint).toBe(false);
    const props = (specTool?.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect(props.part).toEqual({ type: 'string', enum: ['goal', 'criteria', 'requirements', 'references'] });
    expect(props.section).toEqual({ type: 'string' });
    expect(props.number).toEqual({ type: 'integer' });
    const totalChars = JSON.stringify([...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL]).length;
    expect(totalChars).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR10_7_without_part_returns_goal_references_criteria_whole_and_requirements_headings', async () => {
    const longGoal = `Goal text. ${'g'.repeat(4_500)}`;
    const { deps } = await startFakeSpecApi({ ...featureSpecFixture, goal: longGoal });
    const res = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19' });
    expect(res.isError).toBeFalsy();
    const text = getText(res);
    expect(text).toContain(longGoal);
    expect(text).toContain('Invoice layout guide (https://example.invalid/docs/invoicing)');
    expect(text).toContain('Regional tax table (https://example.invalid/docs/tax-codes)');
    expect(text).toContain(featureSpecFixture.criteria);
    expect(text).toContain('20000 chars');
    expect(text).toContain('## Overview');
    expect(text).toContain('## Rules');
    expect(text).toContain('## Edge cases');
    expect(text).toContain('### Case 1');
    expect(text).not.toContain('Not a heading inside code fence');
    expect(text).not.toContain('UNIQUE_SPEC_LINE:');
    expect(text).toContain('section');
    expect(text).toContain('detail: "full"');
    expect(text).not.toContain(IDS.personDevon);
    expect(text).not.toContain('"versions"');
  });

  it('FR10_7_MC_AC31_text_without_headings_over_4000_chars_is_cut_with_full_length', async () => {
    const body = `START-${'a'.repeat(5_188)}-END`;
    const { deps } = await startFakeSpecApi({ ...featureSpecFixture, requirements: body });
    const overviewText = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19' }));
    expect(overviewText).toContain('START-');
    expect(overviewText).not.toContain('-END');
    expect(overviewText).toContain('4000');
    expect(overviewText).toContain('5198');
    expect(overviewText).toContain('detail: "full"');
    const partText = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements' }));
    expect(partText).toContain('4000');
    expect(partText).toContain('5198');
    expect(partText).toContain('Cut');
    expect(partText).not.toContain('-END');
  });

  it('FR10_7_part_and_detail_full_behaviour', async () => {
    const { deps } = await startFakeSpecApi(featureSpecFixture);
    expect(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'goal' }))).toContain(featureSpecFixture.goal);
    const refsText = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'references' }));
    expect(refsText).toContain('https://example.invalid/docs/invoicing');
    expect(refsText).toContain('Regional tax table');
    expect(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'criteria' }))).toContain(featureSpecFixture.criteria);
    const fullPartText = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', detail: 'full' }));
    expect(fullPartText).toContain(featureSpecFixture.requirements);
    expect(fullPartText).toContain('UNIQUE_SPEC_LINE:');
    const parsed = JSON.parse(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', detail: 'full' }))) as { requirements: string; versions: { requirements: number } };
    expect(parsed.requirements).toBe(featureSpecFixture.requirements);
    expect(parsed.versions.requirements).toBe(5);
  });

  it('FR10_7_section_case_insensitive_duplicate_number_and_code_fence_ignored', async () => {
    const { deps } = await startFakeSpecApi(featureSpecFixture);
    const overviewRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'overview' });
    expect(overviewRes.isError).toBeFalsy();
    const overviewText = getText(overviewRes);
    expect(overviewText).toContain('## Overview');
    expect(overviewText).toContain('download monthly invoices');
    expect(overviewText).not.toContain('## Rules');

    const dupRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'Rules' });
    expect(dupRes.isError).toBe(true);
    expect(getText(dupRes)).toContain('2');
    expect(getText(dupRes)).toContain('number');
    expect(getText(dupRes)).toContain('chars');

    const secondRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'rules', number: 2 });
    expect(secondRes.isError).toBeFalsy();
    expect(getText(secondRes)).toContain('UNIQUE_SPEC_LINE:');
    expect(getText(secondRes)).not.toContain('issue date, currency, and tax breakdown');

    const nestedRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'case 1' });
    expect(nestedRes.isError).toBeFalsy();
    expect(getText(nestedRes)).toContain('### Case 1');
    expect(getText(nestedRes)).not.toContain('### Case 2');

    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'Not a heading inside code fence' })).isError).toBe(true);
    const oorRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'Rules', number: 3 });
    expect(oorRes.isError).toBe(true);
    expect(getText(oorRes)).toContain('found 2');
  });

  it('FR10_7_handles_crlf_tilde_fences_empty_spec_invalid_args_and_redacts_secrets', async () => {
    const key = makeValidKey();
    const crlfReq = ['## First', `Contains secret ${key}`, '~~~md', '## Fake tilde heading', '~~~', '## Second', 'Actual second body.'].join('\r\n');
    const { deps, calls } = await startFakeSpecApi({ ...featureSpecFixture, requirements: crlfReq }, key);
    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'notes' })).isError).toBe(true);
    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', section: 'First' })).isError).toBe(true);
    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', number: 2 })).isError).toBe(true);
    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'goal', section: 'First' })).isError).toBe(true);
    expect(calls).toHaveLength(0);

    const firstRes = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'first' });
    expect(firstRes.isError).toBeFalsy();
    const firstText = getText(firstRes);
    expect(firstText).toContain('[REDACTED]');
    expect(firstText).not.toContain(key);
    expect(firstText).toContain('## Fake tilde heading');
    expect(firstText).not.toContain('Actual second body.');
    expect((await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'Fake tilde heading' })).isError).toBe(true);

    const emptyApi = await startFakeSpecApi({ goal: '', criteria: '', requirements: '', references: [], versions: { goal: 0, criteria: 0, requirements: 0, references: 0 }, criteriaTotal: 0, criteriaMet: 0, moduleProgress: [], updatedAt: null, updatedBy: null }, key);
    const emptyRes = await handleEverydayTool(emptyApi.deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19' });
    expect(emptyRes.isError).toBeFalsy();
    expect(getText(emptyRes).toLowerCase()).toContain('empty');
  });
});
