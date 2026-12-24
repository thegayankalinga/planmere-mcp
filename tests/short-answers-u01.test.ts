// FR-10.7, MC-AC34
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpHttpClient } from '../src/http/client.js';
import { OperationListCache, type McpOperationDetail, type McpOperationsResponse } from '../src/operations/list.js';
import { IdResolverCache } from '../src/resolve/cache.js';
import { computeMcpKeyChecksum, readSettings } from '../src/settings.js';
import { handleChangeSpecPart } from '../src/tools/change-spec-part.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools, handleEverydayTool } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { featureSpecFixture, featureWithTracksFixture } from './fixtures/short-answers/data-detail.js';
import { IDS, projectsHarborlineFixture, projectsNorthgateFixture, workspacesFixture } from './fixtures/short-answers/data-items.js';
import { loadContractEverydayOps } from './helpers/contract-tools.js';

const FEAT_19_ID = featureWithTracksFixture.id;
const makeKey = () => { const p = 'pmk_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd'; return `${p}${computeMcpKeyChecksum(p)}`; };
const getText = (r: Awaited<ReturnType<typeof handleEverydayTool>>): string => {
  expect(r.structuredContent).toBeUndefined();
  expect(r.content).toHaveLength(1);
  const first = r.content[0];
  expect(first?.type).toBe('text');
  return first?.type === 'text' ? first.text : '';
};
const extractOps = (withGet = true): McpOperationsResponse => {
  const wanted = withGet ? ['getFeatureSpec', 'updateFeatureSpec', 'getFeature'] : ['getFeatureSpec', 'updateFeatureSpec'];
  return { contractVersion: '0.71.0', items: loadContractEverydayOps().filter((op) => wanted.includes(op.operationId)) };
};
const extractFirstSnippet = (text: string): string => {
  const firstPlace = text.split('\n\n')[1] ?? '';
  const nl = firstPlace.indexOf('\n');
  return nl === -1 ? '' : firstPlace.slice(nl + 1);
};

interface FakeApiOpts {
  spec: Record<string, unknown>;
  feature?: Record<string, unknown>;
  featureStatus?: number;
  includeGetFeature?: boolean;
  key?: string;
  delayMs?: number;
}

describe('U01 find in a spec (FR-10.7, MC-AC34)', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  async function startApi(opts: FakeApiOpts) {
    const key = opts.key ?? makeKey();
    const calls: Array<{ method: string; path: string }> = [];
    const active: string[] = [];
    let overlapSeen = false;
    const specState = { ...opts.spec };
    const ops = extractOps(opts.includeGetFeature ?? true);
    const base = `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects/${IDS.projLumen}/features`;
    const send = (res: import('node:http').ServerResponse, status: number, body: unknown, ct = 'application/json') => {
      res.writeHead(status, { 'content-type': ct });
      res.end(JSON.stringify(body));
    };

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';
      if (url.pathname === '/mcp/v1/operations') { send(res, 200, ops); return; }
      calls.push({ method, path: url.pathname });
      if (url.pathname === '/mcp/v1/me/workspaces') { send(res, 200, workspacesFixture); return; }
      if (url.pathname === `/mcp/v1/workspaces/${IDS.wsNorthgate}/projects`) { send(res, 200, projectsNorthgateFixture); return; }
      if (url.pathname === `/mcp/v1/workspaces/${IDS.wsHarborline}/projects`) { send(res, 200, projectsHarborlineFixture); return; }
      if (url.pathname === `${base}/F-19` && method === 'GET') { send(res, 200, opts.feature ?? featureWithTracksFixture); return; }
      if ((url.pathname === `${base}/${FEAT_19_ID}` || url.pathname === `${base}/${FEAT_19_ID}/spec`) && method === 'GET') {
        const label = url.pathname.endsWith('/spec') ? 'spec' : 'feature';
        active.push(label);
        if (active.includes('spec') && active.includes('feature')) overlapSeen = true;
        const finish = () => {
          active.splice(active.indexOf(label), 1);
          if (label === 'feature' && opts.featureStatus && opts.featureStatus >= 400) {
            send(res, opts.featureStatus, { type: 'about:blank', title: 'Error', status: opts.featureStatus, code: 'server_error', detail: 'Feature failed.' }, 'application/problem+json');
          } else {
            send(res, 200, label === 'spec' ? specState : (opts.feature ?? featureWithTracksFixture));
          }
        };
        if (opts.delayMs) setTimeout(finish, opts.delayMs); else finish();
        return;
      }
      if (url.pathname === `${base}/${FEAT_19_ID}/spec` && method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, { text: string; version: number }>;
          const versions = { ...(specState.versions as Record<string, number>) };
          for (const [k, v] of Object.entries(body)) { specState[k] = v.text; versions[k] = v.version + 1; }
          specState.versions = versions;
          send(res, 200, specState);
        });
        return;
      }
      send(res, 404, { code: 'not_found', message: `Unhandled ${url.pathname}` });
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
      calls,
      getSpec: () => specState,
      didOverlap: () => overlapSeen
    };
  }

  it('MC_AC34_get_feature_spec_schema_adds_find_and_stays_in_20000_budget', () => {
    const everyday = buildEverydayTools(loadContractEverydayOps());
    const specTool = everyday.find((t) => t.name === 'get_feature_spec');
    expect(specTool?.annotations?.readOnlyHint).toBe(true);
    expect(specTool?.annotations?.destructiveHint).toBe(false);
    expect((specTool?.inputSchema.properties as Record<string, unknown>).find).toEqual({ type: 'string' });
    const total = JSON.stringify([...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL]).length;
    expect(total).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR10_7_find_in_list_returns_feature_line_part_item_and_context', async () => {
    const { deps } = await startApi({ spec: featureSpecFixture });
    const res = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', find: 'READ-ONLY' });
    expect(res.isError).toBeFalsy();
    const text = getText(res);
    const first = text.split('\n')[0] ?? '';
    expect(first).toContain('F-19');
    expect(first).toContain(featureWithTracksFixture.status);
    expect(first).toContain(featureWithTracksFixture.name);
    expect(first).toContain(String(featureWithTracksFixture.expectedFinish));
    expect(text).toContain('criteria');
    expect(text).toContain('- [x] PDF lists invoice number, date, currency, and VAT breakdown.');
    expect(text).toContain('- [ ] Non-billing members receive a clear read-only message.');
    expect(text).toContain('- [ ] Credit notes link back to the original invoice.');
    expect(text).not.toContain('UNIQUE_SPEC_LINE:');
  });

  it('FR10_7_find_in_table_returns_row_with_neighbor_lines_and_headings', async () => {
    const requirements = ['## Billing', '### Tax rates', '| Code | Rate | Note |', '| --- | --- | --- |', '| VAT20 | 20% | Standard invoice rate |', '| ZERO | 0% | Export exempt |', 'Footer note.'].join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'vat20' }));
    expect(text).toContain('requirements > ## Billing > ### Tax rates');
    expect(text).toContain('| --- | --- | --- |');
    expect(text).toContain('| VAT20 | 20% | Standard invoice rate |');
    expect(text).toContain('| ZERO | 0% | Export exempt |');
  });

  it('FR10_7_find_in_code_block_preserves_heading_above_fence', async () => {
    const requirements = ['## API format', 'Example:', '```json', '## Fake heading inside code', '{ "invoiceCode": "INV-900" }', '```', 'Done.'].join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'inv-900' }));
    expect(text).toContain('requirements > ## API format');
    expect(text).not.toContain('## Fake heading\n');
    expect(text).not.toContain('> ## Fake heading inside code');
    expect(text).toContain('## Fake heading inside code');
    expect(text).toContain('{ "invoiceCode": "INV-900" }');
    expect(text).toContain('```');
  });

  it('FR10_7_find_at_very_start_and_very_end', async () => {
    const requirements = ['START_MARKER first line', 'Second line', 'Middle', 'Second last', 'END_MARKER last line'].join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements } });
    expect(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'START_MARKER' }))).toContain('START_MARKER first line');
    expect(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'END_MARKER' }))).toContain('END_MARKER last line');
  });

  it('FR10_7_find_preserves_crlf_trailing_spaces_and_dollar_verbatim', async () => {
    const crlfReq = ['## Money', 'Price line   ', 'Amount $& $$ $1 MATCH_DOLLAR  ', 'After line'].join('\r\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements: crlfReq } });
    const res = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'match_dollar' });
    expect(res.isError).toBeFalsy();
    expect(extractFirstSnippet(getText(res))).toBe('## Money\r\nPrice line   \r\nAmount $& $$ $1 MATCH_DOLLAR  \r\nAfter line');
  });

  it('FR10_7_find_excerpt_used_directly_as_old_in_change_spec_part_saves_without_edits', async () => {
    const crlfReq = ['## Money', 'Price line   ', 'Amount $& $$ $1 MATCH_DOLLAR  ', 'After line'].join('\r\n');
    const { deps, getSpec } = await startApi({ spec: { ...featureSpecFixture, requirements: crlfReq } });
    const snippet = extractFirstSnippet(getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'match_dollar' })));
    expect(snippet).toContain('\r\n');
    const changeRes = await handleChangeSpecPart(deps, { project: 'LMN01', item: 'F-19', part: 'requirements', old: snippet, new: snippet.replace('MATCH_DOLLAR', 'UPDATED_DOLLAR') });
    expect(changeRes.isError).toBeUndefined();
    expect(getSpec().requirements).toBe(['## Money', 'Price line   ', 'Amount $& $$ $1 UPDATED_DOLLAR  ', 'After line'].join('\r\n'));
  });

  it('FR10_7_find_six_places_caps_at_5_reports_total_and_headings', async () => {
    const requirements = [1, 2, 3, 4, 5, 6].map((n) => `## Sec ${n}\n- NEEDLE item ${n}\n- other ${n}`).join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'needle' }));
    expect(text.length).toBeLessThanOrEqual(1_500);
    expect(text).toContain('NEEDLE item 1');
    expect(text).toContain('NEEDLE item 5');
    expect(text).not.toContain('NEEDLE item 6');
    expect(text).toContain('6');
    expect(text).toContain('Sec 6');
  });

  it('FR10_7_find_caps_at_1500_chars_without_cutting_inside_a_line', async () => {
    const line = (n: number) => `LONG_HIT_${n} ` + 'x'.repeat(450);
    const requirements = ['## A', line(1), '', '## B', line(2), '', '## C', line(3), '', '## D', line(4)].join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'long_hit' }));
    expect(text.length).toBeLessThanOrEqual(1_500);
    expect(text).toContain(line(1));
    expect(text).not.toContain(line(4));
    expect(text).toContain('4');
    expect(text).toContain('## D');
  });

  it('FR10_7_find_nothing_found_lists_at_most_20_headings', async () => {
    const req = Array.from({ length: 25 }, (_, i) => `## Heading ${i + 1}\nBody ${i + 1}`).join('\n');
    const { deps } = await startApi({ spec: { ...featureSpecFixture, requirements: req } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', find: 'zzzzzz' }));
    expect(text.toLowerCase()).toContain('no match');
    expect(text).toContain('Heading 1');
    expect(text).toContain('Heading 20');
    expect(text).not.toContain('Heading 21');
  });

  it('FR10_7_find_with_section_or_number_or_short_find_refused_without_api_calls', async () => {
    const { deps, calls } = await startApi({ spec: featureSpecFixture });
    const r1 = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', section: 'Rules', find: 'abc' });
    expect(r1.isError).toBe(true);
    expect(getText(r1).toLowerCase()).toContain('section');
    const r2 = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', number: 2, find: 'abc' });
    expect(r2.isError).toBe(true);
    expect(getText(r2).toLowerCase()).toContain('number');
    const r3 = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', find: 'ab' });
    expect(r3.isError).toBe(true);
    expect(getText(r3)).toContain('3');
    const r4 = await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'references', find: 'http' });
    expect(r4.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('FR10_7_find_with_part_searches_only_that_part_and_without_part_searches_goal_criteria_requirements', async () => {
    const spec = { ...featureSpecFixture, goal: 'SHARED_TERM in goal', criteria: '- [ ] SHARED_TERM in criteria', requirements: '## R\nSHARED_TERM in requirements', references: [{ url: 'https://example.invalid/SHARED_TERM', title: 'SHARED_TERM ref' }] };
    const { deps } = await startApi({ spec });
    const onlyCriteria = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'criteria', find: 'shared_term' }));
    expect(onlyCriteria).toContain('SHARED_TERM in criteria');
    expect(onlyCriteria).not.toContain('SHARED_TERM in goal');
    expect(onlyCriteria).not.toContain('SHARED_TERM in requirements');
    const allThree = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', find: 'shared_term' }));
    expect(allThree).toContain('SHARED_TERM in goal');
    expect(allThree).toContain('SHARED_TERM in criteria');
    expect(allThree).toContain('SHARED_TERM in requirements');
    expect(allThree).not.toContain('SHARED_TERM ref');
  });

  it('FR10_7_find_get_feature_failure_and_missing_op_omit_feature_line_and_say_so', async () => {
    const failApi = await startApi({ spec: featureSpecFixture, featureStatus: 500 });
    const failRes = await handleEverydayTool(failApi.deps, 'get_feature_spec', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEAT_19_ID }, find: 'UNIQUE_SPEC_LINE' });
    expect(failRes.isError).toBeFalsy();
    expect(getText(failRes)).toContain('unavailable');
    expect(getText(failRes)).not.toContain(featureWithTracksFixture.name);
    expect(getText(failRes)).toContain('UNIQUE_SPEC_LINE:');

    const noOpApi = await startApi({ spec: featureSpecFixture, includeGetFeature: false });
    const noOpRes = await handleEverydayTool(noOpApi.deps, 'get_feature_spec', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEAT_19_ID }, find: 'UNIQUE_SPEC_LINE' });
    expect(noOpRes.isError).toBeFalsy();
    expect(getText(noOpRes)).toContain('unavailable');
    expect(getText(noOpRes)).toContain('UNIQUE_SPEC_LINE:');
  });

  it('FR10_7_find_redacts_secrets_in_spec_feature_and_errors', async () => {
    const key = makeKey();
    const spec = { ...featureSpecFixture, requirements: `## Sec\nLine with SECRET_FIND ${key} here` };
    const { deps } = await startApi({ spec, key, feature: { ...featureWithTracksFixture, name: `Name ${key}` } });
    const text = getText(await handleEverydayTool(deps, 'get_feature_spec', { project: 'LMN01', item: 'F-19', part: 'requirements', find: 'secret_find' }));
    expect(text).toContain('[REDACTED]');
    expect(text).not.toContain(key);
  });

  it('FR10_7_find_runs_feature_and_spec_requests_side_by_side', async () => {
    const { deps, didOverlap } = await startApi({ spec: featureSpecFixture, delayMs: 40 });
    const res = await handleEverydayTool(deps, 'get_feature_spec', { path: { id: IDS.wsNorthgate, projectId: IDS.projLumen, featureId: FEAT_19_ID }, find: 'UNIQUE_SPEC_LINE' });
    expect(res.isError).toBeFalsy();
    expect(didOverlap()).toBe(true);
  });
});
