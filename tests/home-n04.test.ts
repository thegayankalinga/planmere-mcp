// FR-10.9, FR-10.11, FR-10.13, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { handleCreateTaskGroup } from '../src/tools/create-task-group.js';
import { PendingTaskGroupStore } from '../src/tools/create-task-group-store.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { handleFinish } from '../src/tools/finish.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import { getText, makeKey, makeTaskItem, startFakeN04Api } from './helpers/n04-api.js';

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('N04 create_task_group and finish group (FR-10.9, FR-10.11, FR-10.13, MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC32_N04_all_tools_fit_under_20000_with_expected_schema_and_annotations', () => {
    const base = loadContractEverydayOps();
    const activity = loadContractOp('listProjectActivity');
    const upNext = loadContractOp('getMyUpNext');
    const tickOp = loadContractOp('tickTaskStep');
    const createGroupOp = loadContractOp('createTaskGroup');
    expect(createGroupOp).toBeDefined();

    const everyday = buildEverydayTools([
      ...base,
      ...(activity ? [activity] : []),
      ...(upNext ? [upNext] : []),
      ...(tickOp ? [tickOp] : []),
      createGroupOp!
    ]);

    const tool = everyday.find((t) => t.name === 'create_task_group');
    expect(tool).toBeDefined();
    expect(tool?.description).toBe('Create a task group with its tasks.');
    expect(tool?.annotations).toEqual({ destructiveHint: false, openWorldHint: false });
    const props = (tool?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
    expect(props.tasks?.description).toContain('- [ ]');

    const finishTool = everyday.find((t) => t.name === 'finish');
    const finishProps = (finishTool?.inputSchema.properties ?? {}) as Record<string, { type?: string }>;
    expect(finishProps.group?.type).toBe('boolean');

    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR_10_13_N04_hidden_when_server_lacks_createTaskGroup', async () => {
    const base = loadContractEverydayOps();
    const everyday = buildEverydayTools(base);
    expect(everyday.find((t) => t.name === 'create_task_group')).toBeUndefined();

    const { deps } = await startFakeN04Api(servers, { includeCreateTaskGroup: false });
    const res = await handleCreateTaskGroup(deps, { project: 'MBA01', name: 'Guide' });
    expect(res.isError).toBe(true);
    expect(getText(res)).toContain('createTaskGroup');
  });

  it('FR_10_13_N04_creates_group_with_uuidv7_ids_short_and_full_answers_and_redacts', async () => {
    const { deps, requests, key } = await startFakeN04Api(servers);

    const res = await handleCreateTaskGroup(deps, {
      project: 'MBA01',
      name: 'Release Apple Sign In',
      notes: 'Checklist for release',
      in_order: true,
      private: false,
      tasks: [
        { name: 'Configure redirect URLs', notes: '- [ ] Add prod callback\n- [ ] Add staging callback', dueDate: '2026-10-08', needsAbout: 'min30' },
        { name: 'Verify login flow', needsAbout: 'hour1' }
      ]
    });

    expect(res.isError).toBeUndefined();
    const text = getText(res);
    const lines = text.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('T-30');
    expect(lines[0]).toContain('Release Apple Sign In');
    expect(lines[0]).toContain('in order');
    expect(lines[1]).toBe('T-31 | Configure redirect URLs');
    expect(lines[2]).toBe('T-32 | Verify login flow');

    const post = requests.find((r) => r.method === 'POST');
    const sent = post?.body as {
      id: string; name: string; notes: string; inOrder: boolean; private: boolean;
      tasks: Array<{ id: string; name: string; notes?: string; dueDate?: string; needsAbout?: string }>;
    };
    expect(sent.id).toMatch(UUID_V7_RE);
    expect(sent.inOrder).toBe(true);
    expect(sent.private).toBe(false);
    expect(sent.tasks).toHaveLength(2);
    expect(sent.tasks[0]?.id).toMatch(UUID_V7_RE);
    expect(sent.tasks[1]?.id).toMatch(UUID_V7_RE);
    expect(new Set([sent.id, sent.tasks[0]?.id, sent.tasks[1]?.id]).size).toBe(3);

    // detail: "full" returns compact JSON and redacts secrets
    const fullRes = await handleCreateTaskGroup(deps, {
      project: 'MBA01',
      name: `Secret ${key} guide`,
      detail: 'full'
    });
    expect(fullRes.isError).toBeUndefined();
    const fullText = getText(fullRes);
    expect(fullText).not.toContain(key);
    expect(fullText).not.toContain('\n');
    const parsed = JSON.parse(fullText) as { group: { name: string }; tasks: unknown[] };
    expect(parsed.group.name).toContain('[REDACTED]');
    expect(parsed.tasks).toEqual([]);
  });

  it('FR_10_13_N04_validates_against_original_contract_schema_before_sending', async () => {
    const { deps, requests } = await startFakeN04Api(servers);

    const badNeedsAbout = await handleCreateTaskGroup(deps, {
      project: 'MBA01',
      name: 'Guide',
      tasks: [{ name: 'Step 1', needsAbout: 'forever' }]
    });
    expect(badNeedsAbout.isError).toBe(true);
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    const badExtra = await handleCreateTaskGroup(deps, {
      project: 'MBA01',
      name: 'Guide',
      unknownField: 123
    });
    expect(badExtra.isError).toBe(true);
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('FR_10_13_N04_reuses_exact_ids_after_5xx_or_network_error_within_10_minutes_and_says_sent_again', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new PendingTaskGroupStore(() => nowMs);
    let attempts = 0;

    const { deps, requests } = await startFakeN04Api(servers, {
      pendingTaskGroups: store,
      onCreateTaskGroup: (body) => {
        attempts += 1;
        if (attempts === 1) {
          return { status: 500, body: { code: 'internal_error', title: 'Internal error', status: 500 } };
        }
        const children = (body.tasks as Array<Record<string, unknown>>).map((t, i) =>
          makeTaskItem({ id: t.id, code: `T-${31 + i}`, name: t.name })
        );
        return {
          status: 201,
          body: { group: makeTaskItem({ id: body.id, code: 'T-30', name: body.name }), tasks: children }
        };
      }
    });

    const args = {
      project: 'MBA01',
      name: 'Release guide',
      in_order: true,
      tasks: [{ name: 'First task' }, { name: 'Second task' }]
    };

    const first = await handleCreateTaskGroup(deps, args);
    expect(first.isError).toBe(true);
    const posts1 = requests.filter((r) => r.method === 'POST');
    expect(posts1).toHaveLength(1);
    const firstBody = posts1[0]!.body as { id: string; tasks: Array<{ id: string }> };
    expect(getText(first)).toContain(firstBody.id);

    // Retry 5 minutes later -> reuses exact IDs and says sent again
    nowMs += 5 * 60 * 1000;
    const second = await handleCreateTaskGroup(deps, args);
    expect(second.isError).toBeUndefined();
    const posts2 = requests.filter((r) => r.method === 'POST');
    expect(posts2).toHaveLength(2);
    const secondBody = posts2[1]!.body as { id: string; tasks: Array<{ id: string }> };
    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody.tasks.map((t) => t.id)).toEqual(firstBody.tasks.map((t) => t.id));
    expect(getText(second).toLowerCase()).toContain('sent again');

    // A third identical call after success gets brand-new IDs (pending entry cleared on success)
    const third = await handleCreateTaskGroup(deps, args);
    expect(third.isError).toBeUndefined();
    const posts3 = requests.filter((r) => r.method === 'POST');
    const thirdBody = posts3[2]!.body as { id: string };
    expect(thirdBody.id).not.toBe(firstBody.id);
    expect(getText(third).toLowerCase()).not.toContain('sent again');
  });

  it('FR_10_13_N04_retry_expires_after_10min_isolates_per_key_and_clears_on_4xx_or_changed_content', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new PendingTaskGroupStore(() => nowMs);
    let mode: 'destroy' | '409' | 'ok' = 'destroy';

    const { deps: depsA, requests, makeDeps } = await startFakeN04Api(servers, {
      pendingTaskGroups: store,
      keySuffix: 'keyA',
      onCreateTaskGroup: (body) => {
        if (mode === 'destroy') return 'destroy';
        if (mode === '409') {
          return { status: 409, body: { code: 'limit_reached', title: 'Limit reached', status: 409 } };
        }
        return {
          status: 201,
          body: { group: makeTaskItem({ id: body.id, code: 'T-30', name: body.name }), tasks: [] }
        };
      }
    });
    const { deps: depsB } = await makeDeps(makeKey('keyB'));

    const args = { project: 'MBA01', name: 'Deploy checklist', tasks: [{ name: 'Step A' }] };

    // 1. Network drop stores pending IDs for key A and includes group ID in error
    const errNet = await handleCreateTaskGroup(depsA, args);
    expect(errNet.isError).toBe(true);
    const id1 = (requests.filter((r) => r.method === 'POST')[0]!.body as { id: string }).id;
    expect(getText(errNet)).toContain(id1);

    // 2. Different MCP key (key B) does NOT reuse key A's pending IDs
    mode = 'ok';
    const resB = await handleCreateTaskGroup(depsB, args);
    expect(resB.isError).toBeUndefined();
    const idB = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    expect(idB).not.toBe(id1);
    expect(getText(resB).toLowerCase()).not.toContain('sent again');

    // 3. Different project or different content for key A gets fresh IDs (leaves original pending intact)
    const resOtherProj = await handleCreateTaskGroup(depsA, { ...args, project: 'WEB02' });
    expect(resOtherProj.isError).toBeUndefined();
    const idOtherProj = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    expect(idOtherProj).not.toBe(id1);

    // 4. Definitive 4xx on retry reuses id1 once, then clears pending entry
    mode = '409';
    const err409 = await handleCreateTaskGroup(depsA, args);
    expect(err409.isError).toBe(true);
    const id409 = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    expect(id409).toBe(id1);

    mode = 'ok';
    const after409 = await handleCreateTaskGroup(depsA, args);
    expect(after409.isError).toBeUndefined();
    const idAfter409 = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    expect(idAfter409).not.toBe(id1);

    // 5. Expiry after 10 minutes generates fresh IDs
    mode = 'destroy';
    await handleCreateTaskGroup(depsA, args);
    const idBeforeExpiry = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    nowMs += 10 * 60 * 1000 + 1;
    mode = 'ok';
    const afterExpiry = await handleCreateTaskGroup(depsA, args);
    expect(afterExpiry.isError).toBeUndefined();
    const idAfterExpiry = (requests.filter((r) => r.method === 'POST').at(-1)!.body as { id: string }).id;
    expect(idAfterExpiry).not.toBe(idBeforeExpiry);
    expect(getText(afterExpiry).toLowerCase()).not.toContain('sent again');
  });

  it('FR_10_9_N04_finish_group_with_open_tasks_refuses_and_requires_explicit_group_true', async () => {
    let openCount = 3;
    const { deps, requests } = await startFakeN04Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ code: 'T-30', status: 'open' }) }),
      onCompleteTask: (raw) => {
        const body = (raw ?? {}) as { finishGroupTasks?: boolean; completionDate?: string };
        if (body.finishGroupTasks !== true) {
          return {
            status: 409,
            body: { title: 'Conflict', status: 409, code: 'group_has_open_tasks', detail: `This task group still has ${openCount} open tasks.`, openTaskCount: openCount }
          };
        }
        return {
          status: 200,
          body: makeTaskItem({ code: 'T-30', status: 'done', completionDate: body.completionDate ?? '2026-10-08' })
        };
      }
    });

    // Without group: never sends finishGroupTasks: true
    const refused3 = await handleFinish(deps, { project: 'MBA01', item: 'T-30' });
    expect(refused3.isError).toBe(true);
    expect(getText(refused3)).toBe('3 tasks are still open. Call finish again with group: true.');
    expect(requests.filter((r) => r.method === 'POST').at(-1)?.body).toEqual({});

    // Singular open task count + explicit group: false still does not send finishGroupTasks: true
    openCount = 1;
    const refused1 = await handleFinish(deps, { project: 'MBA01', item: 'T-30', group: false });
    expect(refused1.isError).toBe(true);
    expect(getText(refused1)).toBe('1 task is still open. Call finish again with group: true.');
    expect(requests.filter((r) => r.method === 'POST').at(-1)?.body).toEqual({});

    // Explicit group: true sends finishGroupTasks: true
    const ok = await handleFinish(deps, {
      project: 'MBA01',
      item: 'T-30',
      group: true,
      date: '2026-10-09'
    });
    expect(ok.isError).toBeUndefined();
    expect(requests.filter((r) => r.method === 'POST').at(-1)?.body).toEqual({
      completionDate: '2026-10-09',
      finishGroupTasks: true
    });
    expect(getText(ok)).toBe('T-30 | done | completionDate: 2026-10-09 | finishGroupTasks: true');
  });
});
