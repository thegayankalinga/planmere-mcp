// FR-10.11, FR-10.13, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { handleWhatIsNext } from '../src/tools/what-is-next.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import {
  getText,
  makeUpNextItem,
  makeUpNextResponse,
  PROJ_A1,
  PROJ_A2,
  startFakeN02Api,
  WS_A,
  WS_B
} from './helpers/n02-api.js';

describe('N02 what_is_next tool (FR-10.11, FR-10.13, MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC32_N02_all_tools_including_what_is_next_fit_under_20000_with_read_only_annotations', () => {
    const base = loadContractEverydayOps();
    const activity = loadContractOp('listProjectActivity');
    const upNext = loadContractOp('getMyUpNext');
    expect(upNext).toBeDefined();

    const everyday = buildEverydayTools([...base, ...(activity ? [activity] : []), upNext!]);
    const tool = everyday.find((t) => t.name === 'what_is_next');
    expect(tool).toBeDefined();
    expect(tool?.description).toBe('Your next things to do, in order.');
    expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });

    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR_10_13_N02_old_server_without_getMyUpNext_does_not_offer_what_is_next', async () => {
    const base = loadContractEverydayOps();
    const activity = loadContractOp('listProjectActivity');
    const everyday = buildEverydayTools([...base, ...(activity ? [activity] : [])]);
    expect(everyday.find((t) => t.name === 'what_is_next')).toBeUndefined();

    const { deps } = await startFakeN02Api(servers, { includeUpNext: false });
    const res = await handleWhatIsNext(deps, {});
    expect(res.isError).toBe(true);
    expect(getText(res)).toContain('getMyUpNext');
  });

  it('FR_10_13_N02_passes_timezone_limit_10_keeps_order_and_words_handles_codeless_and_more', async () => {
    const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const items = [
      makeUpNextItem({
        id: '1',
        code: 'T-99',
        title: 'Zebra first item in server order',
        reason: 'Put first by you.',
        projectCode: 'MBA01'
      }),
      makeUpNextItem({
        id: '2',
        kind: 'answer',
        code: null,
        title: 'PR #42 merged for auth flow',
        reason: 'Waiting for your answer on a linked pull request.',
        projectCode: 'PAY02'
      }),
      makeUpNextItem({
        id: '3',
        code: 'T-02',
        title: 'Alpha third item in server order',
        reason: 'Last day to start is today.',
        projectCode: 'MBA01'
      })
    ];
    const { deps, requests } = await startFakeN02Api(servers, {
      onUpNext: () => ({
        status: 200,
        body: makeUpNextResponse({ items, totalCount: 27, nextCursor: 'cur-page-2' })
      })
    });

    const res = await handleWhatIsNext(deps, {});
    expect(res.isError).toBeUndefined();
    const upNextReq = requests.find((r) => r.path === '/mcp/v1/me/up-next');
    expect(upNextReq?.query).toEqual({ timeZone: expectedTz, limit: '10' });

    const lines = getText(res).split('\n');
    expect(lines[0]).toBe('27 items');
    expect(lines[1]).toBe('T-99 | Zebra first item in server order | Put first by you. | MBA01');
    expect(lines[2]).toBe('PR #42 merged for auth flow | Waiting for your answer on a linked pull request. | PAY02');
    expect(lines[3]).toBe('T-02 | Alpha third item in server order | Last day to start is today. | MBA01');
    expect(lines[4]).toBe('24 more. Next page: what_is_next with cursor "cur-page-2"');
    expect(getText(res)).not.toContain('run_operation');
    expect(getText(res)).not.toContain(WS_A.name);
  });

  it('FR_10_13_N02_multiple_workspaces_shows_workspace_name_on_each_line', async () => {
    const items = [
      makeUpNextItem({
        code: 'T-12',
        title: 'Ship mobile release',
        reason: 'Due today.',
        projectCode: 'MBA01',
        workspaceId: WS_A.id,
        workspaceName: WS_A.name
      }),
      makeUpNextItem({
        id: '2',
        code: 'T-04',
        title: 'Verify webhook retry',
        reason: 'Holds back 2 items.',
        projectCode: 'HBR01',
        workspaceId: WS_B.id,
        workspaceName: WS_B.name
      })
    ];
    const { deps } = await startFakeN02Api(servers, {
      onUpNext: () => ({ status: 200, body: makeUpNextResponse({ items, totalCount: 2 }) })
    });

    const res = await handleWhatIsNext(deps, {});
    expect(res.isError).toBeUndefined();
    const lines = getText(res).split('\n');
    expect(lines[0]).toBe('2 items');
    expect(lines[1]).toBe('T-12 | Ship mobile release | Due today. | MBA01 | Northgate Studio');
    expect(lines[2]).toBe('T-04 | Verify webhook retry | Holds back 2 items. | HBR01 | Harbor Labs');
  });

  it('FR_10_13_N02_nothing_to_do_reports_waitingCount', async () => {
    const { deps: deps3 } = await startFakeN02Api(servers, {
      onUpNext: () => ({ status: 200, body: makeUpNextResponse({ items: [], totalCount: 0, waitingCount: 3 }) })
    });
    expect(getText(await handleWhatIsNext(deps3, {}))).toBe('Nothing to do now. 3 are waiting.');

    const { deps: deps1 } = await startFakeN02Api(servers, {
      onUpNext: () => ({ status: 200, body: makeUpNextResponse({ items: [], totalCount: 0, waitingCount: 1 }) })
    });
    expect(getText(await handleWhatIsNext(deps1, {}))).toBe('Nothing to do now. 1 is waiting.');

    const { deps: deps0 } = await startFakeN02Api(servers, {
      onUpNext: () => ({ status: 200, body: makeUpNextResponse({ items: [], totalCount: 0, waitingCount: 0 }) })
    });
    expect(getText(await handleWhatIsNext(deps0, {}))).toBe('Nothing to do now.');
  });

  it('FR_10_13_N02_project_filter_resolves_workspace_filters_and_caps_at_5_pages', async () => {
    const page1 = [
      makeUpNextItem({ id: '1', code: 'T-01', title: 'Other project item', projectId: PROJ_A2, projectCode: 'PAY02' }),
      makeUpNextItem({ id: '2', code: 'T-02', title: 'Target item 1', reason: 'Due today.', projectId: PROJ_A1, projectCode: 'MBA01' })
    ];
    const page2 = [
      makeUpNextItem({ id: '3', code: 'T-03', title: 'Target item 2', reason: 'Due tomorrow.', projectId: PROJ_A1, projectCode: 'MBA01' })
    ];
    const { deps, requests } = await startFakeN02Api(servers, {
      onUpNext: (query) =>
        !query.cursor
          ? { status: 200, body: makeUpNextResponse({ items: page1, totalCount: 3, nextCursor: 'p2' }) }
          : { status: 200, body: makeUpNextResponse({ items: page2, totalCount: 3, nextCursor: null }) }
    });

    const res = await handleWhatIsNext(deps, { project: 'MBA01' });
    expect(res.isError).toBeUndefined();
    const upNextReqs = requests.filter((r) => r.path === '/mcp/v1/me/up-next');
    expect(upNextReqs).toHaveLength(2);
    expect(upNextReqs[0]?.query.workspaceId).toBe(WS_A.id);
    expect(upNextReqs[1]?.query.cursor).toBe('p2');
    const text = getText(res);
    expect(text).toContain('2 items in MBA01');
    expect(text).toContain('T-02 | Target item 1 | Due today. | MBA01');
    expect(text).toContain('T-03 | Target item 2 | Due tomorrow. | MBA01');
    expect(text).not.toContain('Other project item');
    expect(text).not.toContain('Not all pages');

    let pageCalls = 0;
    const { deps: depsCap, requests: capReqs } = await startFakeN02Api(servers, {
      onUpNext: () => {
        pageCalls += 1;
        return {
          status: 200,
          body: makeUpNextResponse({
            items: [
              makeUpNextItem({
                id: `p-${pageCalls}`,
                code: `T-1${pageCalls}`,
                title: `Page ${pageCalls} item`,
                reason: 'Due this week.',
                projectId: pageCalls === 1 ? PROJ_A1 : PROJ_A2,
                projectCode: pageCalls === 1 ? 'MBA01' : 'PAY02'
              })
            ],
            totalCount: 60,
            nextCursor: `cur-${pageCalls + 1}`
          })
        };
      }
    });
    const capRes = await handleWhatIsNext(depsCap, { project: 'MBA01' });
    expect(capRes.isError).toBeUndefined();
    expect(capReqs.filter((r) => r.path === '/mcp/v1/me/up-next')).toHaveLength(5);
    const capText = getText(capRes);
    expect(capText).toContain('T-11 | Page 1 item | Due this week. | MBA01');
    expect(capText).toContain('Not all pages were read');
    expect(capText).toContain('Next page: what_is_next with cursor "cur-6"');
    expect(capText).not.toContain('run_operation');

    const { deps: depsAmb, requests: ambReqs } = await startFakeN02Api(servers, { duplicateProject: true });
    const ambRes = await handleWhatIsNext(depsAmb, { project: 'MBA01' });
    expect(ambRes.isError).toBe(true);
    expect(getText(ambRes)).toContain('Northgate Studio');
    expect(getText(ambRes)).toContain('Harbor Labs');
    expect(ambReqs.filter((r) => r.path === '/mcp/v1/me/up-next')).toHaveLength(0);
  });

  it('FR_10_13_N02_detail_full_returns_compact_json_and_redacts_secrets', async () => {
    let secretKey = '';
    const { deps, key } = await startFakeN02Api(servers, {
      onUpNext: () => ({
        status: 200,
        body: makeUpNextResponse({
          items: [makeUpNextItem({ title: `Rotate ${secretKey} token`, reason: 'Due today.' })],
          totalCount: 1
        })
      })
    });
    secretKey = key;

    const shortRes = await handleWhatIsNext(deps, {});
    expect(shortRes.isError).toBeUndefined();
    expect(getText(shortRes)).not.toContain(key);
    expect(getText(shortRes)).toContain('[REDACTED]');

    const fullRes = await handleWhatIsNext(deps, { detail: 'full' });
    expect(fullRes.isError).toBeUndefined();
    const fullText = getText(fullRes);
    expect(fullText).not.toContain(key);
    expect(fullText).not.toContain('\n');
    const parsed = JSON.parse(fullText) as { items: Array<{ title: string }> };
    expect(parsed.items[0]?.title).toContain('[REDACTED]');

    const badArgRes = await handleWhatIsNext(deps, { extra: 1 });
    expect(badArgRes.isError).toBe(true);
  });

  it('FR_10_13_N02_10_rows_fit_within_1200_char_budget', async () => {
    const items = [
      makeUpNextItem({ id: '1', code: 'T-12', title: 'Provision Apple Sign In service ID', reason: 'Last day to start is today.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '2', code: 'T-15', title: 'Verify webhook signature header', reason: 'Due today.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '3', kind: 'answer', code: null, title: 'PR #42 merged for auth flow', reason: 'Waiting for your answer.', projectCode: 'PAY02' }),
      makeUpNextItem({ id: '4', code: 'F-19', title: 'Backend: Checkout receipt email', reason: 'Holds back 2 items.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '5', code: 'T-21', title: 'Update billing export CSV columns', reason: 'Due tomorrow.', projectCode: 'PAY02' }),
      makeUpNextItem({ id: '6', code: 'T-24', title: 'Review staging smoke test logs', reason: 'Due this week.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '7', code: 'D-04', title: 'Confirm bank sandbox credentials', reason: 'External dependency due Fri.', projectCode: 'PAY02' }),
      makeUpNextItem({ id: '8', code: 'T-28', title: 'Write migration rollback notes', reason: 'Put first by you.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '9', code: 'T-31', title: 'Upload company verification papers', reason: 'Last day to start is Thu.', projectCode: 'MBA01' }),
      makeUpNextItem({ id: '10', code: 'T-34', title: 'Archive legacy OAuth callback', reason: 'Due next week.', projectCode: 'PAY02' })
    ];
    const { deps } = await startFakeN02Api(servers, {
      onUpNext: () => ({
        status: 200,
        body: makeUpNextResponse({ items, totalCount: 34, nextCursor: 'eyJvZmZzZXQiOjEwfQ' })
      })
    });

    const res = await handleWhatIsNext(deps, {});
    expect(res.isError).toBeUndefined();
    const text = getText(res);
    expect(text.split('\n')).toHaveLength(12);
    expect(text.length).toBeLessThanOrEqual(SIZE_BUDGETS.upNext10);
  });
});
