// FR-10.13, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { handleCreateTaskGroup } from '../src/tools/create-task-group.js';
import { PendingTaskGroupStore } from '../src/tools/create-task-group-store.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { handleWhatIsNext, WHAT_IS_NEXT_TOOL } from '../src/tools/what-is-next.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import {
  getText as getN02Text,
  makeUpNextItem,
  makeUpNextResponse,
  PROJ_A1,
  PROJ_A2,
  startFakeN02Api,
  WS_A
} from './helpers/n02-api.js';
import { getText as getN04Text, makeTaskItem, startFakeN04Api } from './helpers/n04-api.js';

interface GroupPostBody {
  readonly id: string;
  readonly name: string;
  readonly tasks: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

describe('N06 fixes from review (FR-10.13, MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('FR_10_13_N06_create_task_group_keeps_ids_across_429_401_and_409_limit_reached', async () => {
    const refusals: ReadonlyArray<{ readonly status: number; readonly body: Record<string, unknown> }> = [
      { status: 429, body: { code: 'rate_limit_exceeded', title: 'Too many requests', status: 429 } },
      { status: 401, body: { code: 'unauthorized', title: 'Unauthorized', status: 401 } },
      { status: 409, body: { code: 'limit_reached', title: 'Limit reached', status: 409 } }
    ];

    for (const refusal of refusals) {
      const store = new PendingTaskGroupStore(() => 1_700_000_000_000);
      let call = 0;
      const { deps, requests } = await startFakeN04Api(servers, {
        pendingTaskGroups: store,
        onCreateTaskGroup: (body) => {
          call += 1;
          if (call === 1) return 'destroy';
          if (call === 2) return refusal;
          const children = (body.tasks as Array<Record<string, unknown>>).map((t, i) =>
            makeTaskItem({ id: t.id, code: `T-${41 + i}`, name: t.name })
          );
          return { status: 201, body: { group: makeTaskItem({ id: body.id, code: 'T-40', name: body.name }), tasks: children } };
        }
      });

      const args = { project: 'MBA01', name: `Guide ${refusal.status}`, tasks: [{ name: 'Step one' }, { name: 'Step two' }] };
      const r1 = await handleCreateTaskGroup(deps, args);
      const r2 = await handleCreateTaskGroup(deps, args);
      const r3 = await handleCreateTaskGroup(deps, args);
      expect(r1.isError).toBe(true);
      expect(r2.isError).toBe(true);
      expect(r3.isError).toBeUndefined();

      const posts = requests.filter((r) => r.method === 'POST').map((r) => r.body as GroupPostBody);
      expect(posts).toHaveLength(3);
      expect(getN04Text(r1)).toContain(posts[0]!.id);
      expect(posts[1]!.id).toBe(posts[0]!.id);
      expect(posts[2]!.id).toBe(posts[0]!.id);
      expect(posts[1]!.tasks.map((t) => t.id)).toEqual(posts[0]!.tasks.map((t) => t.id));
      expect(posts[2]!.tasks.map((t) => t.id)).toEqual(posts[0]!.tasks.map((t) => t.id));
      expect(getN04Text(r3).toLowerCase()).toContain('sent again');
    }
  });

  it('FR_10_13_N06_create_task_group_clears_only_on_id_taken_keeps_nothing_on_first_4xx_and_counts_ttl_from_last_unclear', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new PendingTaskGroupStore(() => nowMs);
    let replyMode: 'destroy' | '429' | 'id_taken' | 'ok' = '429';

    const { deps, requests } = await startFakeN04Api(servers, {
      pendingTaskGroups: store,
      onCreateTaskGroup: (body) => {
        if (replyMode === 'destroy') return 'destroy';
        if (replyMode === '429') return { status: 429, body: { code: 'rate_limit_exceeded', title: 'Too many requests', status: 429 } };
        if (replyMode === 'id_taken') return { status: 409, body: { code: 'id_taken', title: 'Conflict', status: 409 } };
        const children = (body.tasks as Array<Record<string, unknown>>).map((t, i) =>
          makeTaskItem({ id: t.id, code: `T-${51 + i}`, name: t.name })
        );
        return { status: 201, body: { group: makeTaskItem({ id: body.id, code: 'T-50', name: body.name }), tasks: children } };
      }
    });

    const args = { project: 'MBA01', name: 'TTL Guide', tasks: [{ name: 'Task A' }] };
    const lastPost = (): GroupPostBody => requests.filter((r) => r.method === 'POST').at(-1)!.body as GroupPostBody;

    // 1. First-try 4xx keeps nothing
    replyMode = '429';
    expect((await handleCreateTaskGroup(deps, args)).isError).toBe(true);
    const first429 = lastPost();
    replyMode = 'ok';
    const afterFirst429 = await handleCreateTaskGroup(deps, args);
    expect(afterFirst429.isError).toBeUndefined();
    expect(lastPost().id).not.toBe(first429.id);
    expect(getN04Text(afterFirst429).toLowerCase()).not.toContain('sent again');

    // 2. 409 id_taken after unclear clears kept IDs
    replyMode = 'destroy';
    expect((await handleCreateTaskGroup(deps, args)).isError).toBe(true);
    const unclearForTaken = lastPost();
    replyMode = 'id_taken';
    expect((await handleCreateTaskGroup(deps, args)).isError).toBe(true);
    expect(lastPost().id).toBe(unclearForTaken.id);
    replyMode = 'ok';
    const afterIdTaken = await handleCreateTaskGroup(deps, args);
    expect(afterIdTaken.isError).toBeUndefined();
    expect(lastPost().id).not.toBe(unclearForTaken.id);
    expect(getN04Text(afterIdTaken).toLowerCase()).not.toContain('sent again');

    // 3. 10 minutes count from last unclear result (unclear at t=0, unclear at t=6min -> alive at t=13min)
    replyMode = 'destroy';
    await handleCreateTaskGroup(deps, args);
    const idReset = lastPost().id;
    nowMs += 6 * 60 * 1000;
    await handleCreateTaskGroup(deps, args);
    expect(lastPost().id).toBe(idReset);
    nowMs += 7 * 60 * 1000;
    replyMode = 'ok';
    const resReset = await handleCreateTaskGroup(deps, args);
    expect(resReset.isError).toBeUndefined();
    expect(lastPost().id).toBe(idReset);

    // 4. Intermediate 4xx does not extend TTL (unclear at t=0, 429 at t=6min -> expired at t=11min)
    replyMode = 'destroy';
    await handleCreateTaskGroup(deps, args);
    const idNoExtend = lastPost().id;
    nowMs += 6 * 60 * 1000;
    replyMode = '429';
    await handleCreateTaskGroup(deps, args);
    expect(lastPost().id).toBe(idNoExtend);
    nowMs += 5 * 60 * 1000;
    replyMode = 'ok';
    const resExpired = await handleCreateTaskGroup(deps, args);
    expect(resExpired.isError).toBeUndefined();
    expect(lastPost().id).not.toBe(idNoExtend);
  });

  it('FR_10_13_N06_what_is_next_second_page_without_and_with_project_sends_cursor_tz_workspace_and_formats_short', async () => {
    const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const { deps, requests } = await startFakeN02Api(servers, {
      onUpNext: (query) => {
        if (!query.cursor) {
          return {
            status: 200,
            body: makeUpNextResponse({
              items: [
                makeUpNextItem({ id: '1', code: 'T-11', title: 'First', reason: 'Due today.', projectCode: 'MBA01' }),
                makeUpNextItem({ id: '2', code: 'T-12', title: 'Second', reason: 'Due today.', projectCode: 'MBA01' }),
                makeUpNextItem({ id: '3', code: 'T-13', title: 'Third', reason: 'Due tomorrow.', projectCode: 'MBA01' })
              ],
              totalCount: 27,
              nextCursor: 'cur-2'
            })
          };
        }
        if (query.cursor === 'cur-2') {
          return {
            status: 200,
            body: makeUpNextResponse({
              items: [
                makeUpNextItem({ id: '4', code: 'T-14', title: 'Fourth', reason: 'Due this week.', projectCode: 'MBA01' }),
                makeUpNextItem({ id: '5', code: 'T-15', title: 'Fifth', reason: 'Due this week.', projectCode: 'MBA01' })
              ],
              totalCount: 27,
              nextCursor: 'cur-3'
            })
          };
        }
        if (query.cursor === 'cur-3') {
          return {
            status: 200,
            body: makeUpNextResponse({
              items: [makeUpNextItem({ id: '6', code: 'T-16', title: 'Last', reason: 'Due next week.', projectCode: 'MBA01' })],
              totalCount: 27,
              nextCursor: null
            })
          };
        }
        return {
          status: 200,
          body: makeUpNextResponse({
            items: [
              makeUpNextItem({ id: '7', code: 'T-99', title: 'Other', projectId: PROJ_A2, projectCode: 'PAY02' }),
              makeUpNextItem({ id: '8', code: 'T-20', title: 'Project page 2 item', reason: 'Due Fri.', projectId: PROJ_A1, projectCode: 'MBA01' })
            ],
            totalCount: 27,
            nextCursor: query.cursor === 'cur-p2' ? 'cur-p3' : null
          })
        };
      }
    });

    const p1 = await handleWhatIsNext(deps, {});
    expect(p1.isError).toBeUndefined();
    expect(getN02Text(p1).split('\n')[4]).toBe('24 more. Next page: what_is_next with cursor "cur-2"');
    expect(getN02Text(p1)).not.toContain('run_operation');

    const p2 = await handleWhatIsNext(deps, { cursor: 'cur-2' });
    expect(p2.isError).toBeUndefined();
    expect(requests.filter((r) => r.path === '/mcp/v1/me/up-next')[1]?.query).toEqual({
      timeZone: expectedTz,
      limit: '10',
      cursor: 'cur-2'
    });
    expect(getN02Text(p2).split('\n')).toEqual([
      '27 items',
      'T-14 | Fourth | Due this week. | MBA01',
      'T-15 | Fifth | Due this week. | MBA01',
      'More to come. Next page: what_is_next with cursor "cur-3"'
    ]);

    const p3 = await handleWhatIsNext(deps, { cursor: 'cur-3' });
    expect(p3.isError).toBeUndefined();
    expect(getN02Text(p3).split('\n')).toEqual(['27 items', 'T-16 | Last | Due next week. | MBA01']);

    const beforeBad = requests.length;
    expect((await handleWhatIsNext(deps, { cursor: '   ' })).isError).toBe(true);
    expect((await handleWhatIsNext(deps, { cursor: 123 })).isError).toBe(true);
    expect(requests.length).toBe(beforeBad);

    const projP2 = await handleWhatIsNext(deps, { project: 'MBA01', cursor: 'cur-p2' });
    expect(projP2.isError).toBeUndefined();
    const projReqs = requests.filter((r) => r.path === '/mcp/v1/me/up-next' && r.query.cursor === 'cur-p2');
    expect(projReqs).toHaveLength(1);
    expect(projReqs[0]?.query).toEqual({ timeZone: expectedTz, limit: '10', workspaceId: WS_A.id, cursor: 'cur-p2' });
    expect(getN02Text(projP2)).toContain('T-20 | Project page 2 item | Due Fri. | MBA01');
    expect(getN02Text(projP2)).not.toContain('run_operation');
  });

  it('FR_10_13_N06_what_is_next_with_project_names_extra_items_beyond_10_including_codeless', async () => {
    const makeBatch = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const n = start + idx;
        return makeUpNextItem({ id: `m-${n}`, code: `T-${n}`, title: `Task ${n}`, reason: 'Due this week.', projectId: PROJ_A1, projectCode: 'MBA01' });
      });

    let endAfterPage2 = false;
    const { deps } = await startFakeN02Api(servers, {
      onUpNext: (query) => {
        if (!query.cursor) {
          return { status: 200, body: makeUpNextResponse({ items: makeBatch(13, 6), totalCount: 30, nextCursor: 'p2' }) };
        }
        const page2Items = [
          ...makeBatch(19, 4),
          makeUpNextItem({ id: 'm-23', code: 'T-23', title: 'Extra 1', projectId: PROJ_A1, projectCode: 'MBA01' }),
          makeUpNextItem({ id: 'm-24', kind: 'answer', code: null, title: 'PR #42 merged for auth flow', reason: 'Waiting for your answer.', projectId: PROJ_A1, projectCode: 'MBA01' }),
          makeUpNextItem({ id: 'm-25', code: 'T-25', title: 'Extra 3', projectId: PROJ_A1, projectCode: 'MBA01' }),
          makeUpNextItem({ id: 'm-26', code: 'T-26', title: 'Extra 4', projectId: PROJ_A1, projectCode: 'MBA01' })
        ];
        return {
          status: 200,
          body: makeUpNextResponse({
            items: endAfterPage2 ? page2Items.slice(0, 6) : page2Items,
            totalCount: 30,
            nextCursor: endAfterPage2 ? null : 'p3'
          })
        };
      }
    });

    const withMore = await handleWhatIsNext(deps, { project: 'MBA01' });
    expect(withMore.isError).toBeUndefined();
    const lines = getN02Text(withMore).split('\n');
    expect(lines).toHaveLength(13);
    expect(lines[11]).toBe('4 more here: T-23, PR #42 merged for auth flow, T-25, T-26.');
    expect(lines[12]).toBe('Not all pages were read (checked 2 pages). Next page: what_is_next with cursor "p3" and project "MBA01"');
    expect(getN02Text(withMore)).not.toContain('run_operation');

    endAfterPage2 = true;
    const noMorePages = await handleWhatIsNext(deps, { project: 'MBA01' });
    expect(noMorePages.isError).toBeUndefined();
    const endLines = getN02Text(noMorePages).split('\n');
    expect(endLines).toHaveLength(12);
    expect(endLines[11]).toBe('2 more here: T-23, PR #42 merged for auth flow.');
    expect(getN02Text(noMorePages)).not.toContain('Not all pages');
  });

  it('MC_AC32_N06_what_is_next_has_cursor_without_description_and_all_tools_fit_20000', () => {
    const props = (WHAT_IS_NEXT_TOOL.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect(props.cursor).toEqual({ type: 'string' });
    expect(props.cursor?.description).toBeUndefined();

    const base = loadContractEverydayOps();
    const extras = ['listProjectActivity', 'getMyUpNext', 'tickTaskStep', 'createTaskGroup']
      .map((id) => loadContractOp(id))
      .filter((op): op is NonNullable<typeof op> => op !== undefined);
    const allTools = [
      ...buildEverydayTools([...base, ...extras]),
      FIND_OPERATIONS_TOOL,
      DESCRIBE_OPERATION_TOOL,
      RUN_OPERATION_TOOL
    ];
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });
});
