// FR-10.9, FR-10.10, FR-4.6, MC-AC30, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { handleFinish } from '../src/tools/finish.js';
import { handleWhatChanged } from '../src/tools/what-changed.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import {
  activityFixture,
  changePreviewFixture,
  featureWithTracksFixture
} from './fixtures/short-answers/data-detail.js';
import { tasksFixture } from './fixtures/short-answers/data-items.js';
import { answerChars } from './helpers/answer-size.js';
import {
  FEAT_19,
  TASK_01,
  buildAllS09Ops,
  getToolText,
  makeKey,
  startFakeS09Api
} from './helpers/s09-api.js';

describe('S09 finish and what_changed tools (MC-AC30, FR-10.9, FR-10.10)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC30_finish_feature_with_7_open_tracks_one_call_one_line_under_budget', async () => {
    const openFeature = {
      ...featureWithTracksFixture,
      id: FEAT_19,
      code: 'F-19',
      status: 'inProgress',
      warnings: []
    };
    const doneFeature = {
      ...openFeature,
      status: 'done',
      completionDate: '2026-02-13',
      tracksSummary: openFeature.tracksSummary.map((t) => ({
        ...t,
        level: 'done',
        label: 'Done',
        actualDone: '2026-02-13'
      }))
    };

    const { deps, requests } = await startFakeS09Api(servers, {
      feature: openFeature,
      onFinishFeature: (body) => {
        expect(body).toEqual({ to: 'done', tracks: 'finish', completionDate: '2026-02-13' });
        return { status: 200, body: doneFeature };
      }
    });

    const res = await handleFinish(deps, {
      project: 'pph01',
      item: 'f19',
      date: '2026-02-13'
    });
    expect(res.isError).toBeUndefined();
    const text = getToolText(res);
    expect(text).toBe('F-19 | done | 7 tracks done | completionDate: 2026-02-13');
    expect(text.split('\n')).toHaveLength(1);
    expect(answerChars(res)).toBeLessThanOrEqual(SIZE_BUDGETS.finish);
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('MC_AC30_finish_feature_keeps_warnings_and_returns_preview_questions_undecided', async () => {
    const openFeature = { ...featureWithTracksFixture, id: FEAT_19, code: 'F-19', status: 'inProgress' };
    const { deps } = await startFakeS09Api(servers, {
      feature: openFeature,
      onFinishFeature: () => ({ status: 200, body: changePreviewFixture })
    });

    const res = await handleFinish(deps, { item: 'PPH01-F19' });
    expect(res.isError).toBeUndefined();
    const text = getToolText(res);
    expect(text).toContain('Preview: 3 moved');
    expect(text).toContain('warning: F-22 is pinned to 18 Feb, before F-20 finishes on 20 Feb.');
    expect(text).toContain('question [pin_on_non_working_day:');
    expect(text).toContain('choices: move_next_working_day, keep_pin');
    expect(text).toContain('basedOnVersion: 42');
  });

  it('MC_AC30_finish_task_calls_completeProjectTask_with_optional_date', async () => {
    const openTask = { ...tasksFixture.items[0]!, id: TASK_01, code: 'T-01', status: 'open' };
    const { deps, requests } = await startFakeS09Api(servers, {
      task: openTask,
      onFinishTask: (body) => {
        expect(body).toEqual({ completionDate: '2026-02-14' });
        return { status: 200, body: { ...openTask, status: 'done', completionDate: '2026-02-14' } };
      }
    });

    const res = await handleFinish(deps, { project: 'PPH01', item: 't01', date: '2026-02-14' });
    expect(res.isError).toBeUndefined();
    const text = getToolText(res);
    expect(text).toBe('T-01 | done | completionDate: 2026-02-14');
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toContain(`/tasks/${TASK_01}/done`);
  });

  it('MC_AC30_finish_already_done_and_backlog_make_no_save', async () => {
    const doneFeature = { ...featureWithTracksFixture, id: FEAT_19, code: 'F-19', status: 'done' };
    const doneTask = { ...tasksFixture.items[0]!, id: TASK_01, code: 'T-01', status: 'done' };
    const apiDone = await startFakeS09Api(servers, { feature: doneFeature, task: doneTask });

    const featDoneRes = await handleFinish(apiDone.deps, { project: 'PPH01', item: 'F-19' });
    expect(featDoneRes.isError).toBeUndefined();
    expect(getToolText(featDoneRes).toLowerCase()).toContain('already done');
    expect(apiDone.requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    const taskDoneRes = await handleFinish(apiDone.deps, { project: 'PPH01', item: 'T-01' });
    expect(taskDoneRes.isError).toBeUndefined();
    expect(getToolText(taskDoneRes).toLowerCase()).toContain('already done');
    expect(apiDone.requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    const backlogFeature = { ...featureWithTracksFixture, id: FEAT_19, code: 'F-19', status: 'backlog' };
    const apiBacklog = await startFakeS09Api(servers, { feature: backlogFeature });
    const backlogRes = await handleFinish(apiBacklog.deps, { project: 'PPH01', item: 'F-19' });
    expect(backlogRes.isError).toBe(true);
    expect(getToolText(backlogRes).toLowerCase()).toContain('backlog');
    expect(getToolText(backlogRes).toLowerCase()).toContain('plan first');
    expect(apiBacklog.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('MC_AC30_finish_by_uuid_falls_back_from_feature_404_to_task', async () => {
    const openTask = { ...tasksFixture.items[0]!, id: TASK_01, code: 'T-01', status: 'open' };
    const { deps, requests } = await startFakeS09Api(servers, { task: openTask });

    const res = await handleFinish(deps, { project: 'PPH01', item: TASK_01 });
    expect(res.isError).toBeUndefined();
    expect(getToolText(res)).toContain('T-01 | done');
    expect(requests.some((r) => r.method === 'POST' && r.path.endsWith(`/tasks/${TASK_01}/done`))).toBe(true);
  });

  it('MC_AC30_finish_and_what_changed_tool_visibility_and_annotations', () => {
    const rwTools = buildEverydayTools(buildAllS09Ops(false));
    const finishTool = rwTools.find((t) => t.name === 'finish');
    const changedTool = rwTools.find((t) => t.name === 'what_changed');
    expect(finishTool?.annotations?.readOnlyHint).toBe(false);
    expect(finishTool?.annotations?.destructiveHint).toBe(false);
    expect(changedTool?.annotations?.readOnlyHint).toBe(true);
    expect(changedTool?.annotations?.destructiveHint).toBe(false);

    const roTools = buildEverydayTools(buildAllS09Ops(true));
    expect(roTools.find((t) => t.name === 'finish')).toBeUndefined();
    expect(roTools.find((t) => t.name === 'what_changed')).toBeDefined();
  });

  it('FR_10_10_what_changed_limits_to_50_newest_first_and_shows_cursor_and_remaining', async () => {
    const reversed = [...activityFixture.items].reverse();
    const { deps, requests } = await startFakeS09Api(servers, {
      onListActivity: (query) => {
        expect(query.limit).toBe('50');
        expect(query.itemCode).toBe('F-19');
        expect(query.from).toBeTruthy();
        return {
          status: 200,
          body: { items: reversed, nextCursor: 'cursor-page-2-token', keptDays: 90 }
        };
      }
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01', since: 3, item: 'f19' });
    expect(res.isError).toBeUndefined();
    const lines = getToolText(res).split('\n');
    expect(lines[0]).toBe('2026-02-12 (UTC)');
    expect(lines[1]).toMatch(/^17:\d{2}\|/);
    expect(lines.some((l) => l === '2026-02-11')).toBe(true);
    expect(lines.some((l) => l === '2026-02-10')).toBe(true);
    expect(lines.filter((l) => /^\d{2}:\d{2}\|/.test(l))).toHaveLength(50);
    expect(lines.some((l) => l.includes('via MCP: Dev laptop'))).toBe(true);
    expect(lines[lines.length - 1]).toContain('10 more');
    expect(lines[lines.length - 1]).toContain('cursor-page-2-token');
    expect(requests.filter((r) => r.path.endsWith('/activity'))).toHaveLength(1);
  });

  it('FR_10_10_what_changed_defaults_since_to_1_day_and_accepts_date_and_full_detail', async () => {
    let seenQuery: Record<string, string> = {};
    const { deps } = await startFakeS09Api(servers, {
      onListActivity: (query) => {
        seenQuery = query;
        return {
          status: 200,
          body: { items: activityFixture.items.slice(0, 2), nextCursor: null, keptDays: 90 }
        };
      }
    });

    const defaultRes = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(defaultRes.isError).toBeUndefined();
    const fromMs = Date.parse(seenQuery.from ?? '');
    const diffHours = (Date.now() - fromMs) / 3_600_000;
    expect(diffHours).toBeGreaterThan(23.9);
    expect(diffHours).toBeLessThan(24.1);

    const dateRes = await handleWhatChanged(deps, { project: 'PPH01', since: '2026-02-01', detail: 'full' });
    expect(dateRes.isError).toBeUndefined();
    expect(seenQuery.from).toBe('2026-02-01T00:00:00Z');
    const parsed = JSON.parse(getToolText(dateRes)) as { items: unknown[] };
    expect(parsed.items).toHaveLength(2);
  });

  it('FR_10_10_what_changed_viewer_403_returns_one_sentence_and_never_leaks_key', async () => {
    const key = makeKey('s09x');
    const { deps } = await startFakeS09Api(servers, {
      key,
      onListActivity: () => ({
        status: 403,
        body: { code: 'forbidden', title: 'Forbidden', status: 403, detail: `No access for ${key}` },
        contentType: 'application/problem+json'
      })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBe(true);
    const text = getToolText(res);
    expect(text.toLowerCase()).toContain('viewer');
    expect(text.split('\n')).toHaveLength(1);
    expect(text).not.toContain(key);
  });

  it('FR_10_10_what_changed_preserves_workspace_mcp_disabled_403', async () => {
    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({
        status: 403,
        body: { code: 'mcp_disabled_for_workspace', title: 'MCP disabled for workspace', status: 403 },
        contentType: 'application/problem+json'
      })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBe(true);
    expect(getToolText(res)).toContain('mcp_disabled_for_workspace');
  });
});
