// FR-10.10, MC-AC34
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { handleWhatChanged } from '../src/tools/what-changed.js';
import { activityFixture } from './fixtures/short-answers/data-detail.js';
import { getToolText, makeKey, startFakeS09Api } from './helpers/s09-api.js';

interface TestEntry {
  id: string;
  occurredAt: string;
  entryKind?: string;
  cause?: string;
  actor: { userId: string; displayName: string } | null;
  person?: { id: string; name: string } | null;
  causeText?: string | null;
  item: { kind: string; id: string; code?: string | null; name?: string | null };
  changes: Array<{ field: string; oldValue: unknown; newValue: unknown }>;
  knockOnCount?: number;
  via: { kind: string; keyName?: string } | null;
}

function makeEntry(overrides: Partial<TestEntry> & Pick<TestEntry, 'id' | 'occurredAt'>): TestEntry {
  return {
    entryKind: 'change',
    cause: 'user',
    actor: { userId: 'u-1', displayName: 'Nora Lind' },
    person: null,
    causeText: null,
    item: { kind: 'feature', id: 'f-19', code: 'F-19', name: 'Invoice downloads' },
    changes: [{ field: 'status', oldValue: 'ready', newValue: 'inProgress' }],
    knockOnCount: 0,
    via: null,
    ...overrides
  };
}

describe('U02 what_changed grouped output without repeating (FR-10.10, MC-AC34)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('FR_10_10_two_people_in_turn_prints_actor_only_where_it_changes', async () => {
    const items = [
      makeEntry({ id: 'e1', occurredAt: '2026-12-23T14:20:00Z', actor: { userId: 'u-1', displayName: 'Nora Lind' }, item: { kind: 'feature', id: 'f-1', code: 'F-1' }, changes: [{ field: 'status', oldValue: 'backlog', newValue: 'ready' }] }),
      makeEntry({ id: 'e2', occurredAt: '2026-12-23T14:15:00Z', actor: { userId: 'u-1', displayName: 'Nora Lind' }, item: { kind: 'feature', id: 'f-2', code: 'F-2' }, changes: [{ field: 'status', oldValue: 'ready', newValue: 'inProgress' }] }),
      makeEntry({ id: 'e3', occurredAt: '2026-12-23T14:10:00Z', actor: { userId: 'u-2', displayName: 'Tariq Bell' }, item: { kind: 'feature', id: 'f-3', code: 'F-3' }, changes: [{ field: 'expectedFinish', oldValue: '2026-12-28', newValue: '2026-12-30' }] }),
      makeEntry({ id: 'e4', occurredAt: '2026-12-23T14:05:00Z', actor: { userId: 'u-2', displayName: 'Tariq Bell' }, item: { kind: 'feature', id: 'f-4', code: 'F-4' }, changes: [{ field: 'expectedFinish', oldValue: '2026-12-29', newValue: '2026-12-31' }] }),
      makeEntry({ id: 'e5', occurredAt: '2026-12-23T14:00:00Z', actor: { userId: 'u-1', displayName: 'Nora Lind' }, item: { kind: 'feature', id: 'f-5', code: 'F-5' }, changes: [{ field: 'priority', oldValue: 'low', newValue: 'high' }] })
    ];

    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items, nextCursor: null } })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBeUndefined();
    const lines = getToolText(res).split('\n');
    expect(lines).toEqual([
      '2026-12-23 (UTC)',
      '14:20|Nora Lind|F-1|status backlog -> ready',
      '14:15|F-2|status ready -> inProgress',
      '14:10|Tariq Bell|F-3|expectedFinish 2026-12-28 -> 2026-12-30',
      '14:05|F-4|expectedFinish 2026-12-29 -> 2026-12-31',
      '14:00|Nora Lind|F-5|priority low -> high'
    ]);
  });

  it('FR_10_10_change_over_midnight_groups_under_utc_days_with_utc_on_first_line', async () => {
    const items = [
      makeEntry({ id: 'e1', occurredAt: '2026-12-23T23:30:00-02:00', item: { kind: 'feature', id: 'f-1', code: 'F-1' }, changes: [{ field: 'status', oldValue: 'inProgress', newValue: 'done' }] }),
      makeEntry({ id: 'e2', occurredAt: '2026-12-24T00:05:00Z', item: { kind: 'feature', id: 'f-2', code: 'F-2' }, changes: [{ field: 'status', oldValue: 'ready', newValue: 'inProgress' }] }),
      makeEntry({ id: 'e3', occurredAt: '2026-12-23T23:55:00Z', item: { kind: 'feature', id: 'f-3', code: 'F-3' }, changes: [{ field: 'status', oldValue: 'backlog', newValue: 'ready' }] })
    ];

    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items, nextCursor: null } })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBeUndefined();
    const text = getToolText(res);
    expect(text.split('\n')).toEqual([
      '2026-12-24 (UTC) | all by Nora Lind',
      '01:30|F-1|status inProgress -> done',
      '00:05|F-2|status ready -> inProgress',
      '2026-12-23',
      '23:55|F-3|status backlog -> ready'
    ]);
    expect(text.match(/2026-12-24/g)).toHaveLength(1);
    expect(text.match(/2026-12-23/g)).toHaveLength(1);
    expect(text.match(/Nora Lind/g)).toHaveLength(1);
  });

  it('FR_10_10_three_fields_same_item_same_actor_same_minute_merge_into_one_line', async () => {
    const items = [
      makeEntry({ id: 'e1', occurredAt: '2026-12-23T11:44:50Z', changes: [{ field: 'status', oldValue: 'ready', newValue: 'inProgress' }] }),
      makeEntry({ id: 'e2', occurredAt: '2026-12-23T11:44:30Z', changes: [{ field: 'expectedFinish', oldValue: '2026-12-25', newValue: '2026-12-27' }] }),
      makeEntry({ id: 'e3', occurredAt: '2026-12-23T11:44:10Z', changes: [{ field: 'expectedFinish', oldValue: '2026-12-24', newValue: '2026-12-25' }] }),
      makeEntry({ id: 'e4', occurredAt: '2026-12-23T11:44:05Z', item: { kind: 'feature', id: 'f-20', code: 'F-20' }, changes: [{ field: 'priority', oldValue: 'low', newValue: 'high' }] }),
      makeEntry({ id: 'e5', occurredAt: '2026-12-23T11:44:02Z', actor: { userId: 'u-2', displayName: 'Mina Sato' }, item: { kind: 'feature', id: 'f-20', code: 'F-20' }, changes: [{ field: 'status', oldValue: 'backlog', newValue: 'ready' }] })
    ];

    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items, nextCursor: null } })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBeUndefined();
    expect(getToolText(res).split('\n')).toEqual([
      '2026-12-23 (UTC)',
      '11:44|Nora Lind|F-19|status ready -> inProgress; expectedFinish 2026-12-25 -> 2026-12-27; expectedFinish 2026-12-24 -> 2026-12-25',
      '11:44|F-20|priority low -> high',
      '11:44|Mina Sato|F-20|status backlog -> ready'
    ]);
  });

  it('FR_10_10_via_mcp_key_sole_actor_and_switching_between_keys', async () => {
    const soleItems = [
      makeEntry({ id: 's1', occurredAt: '2026-12-23T09:10:00Z', via: { kind: 'mcp', keyName: 'Dev laptop' } }),
      makeEntry({ id: 's2', occurredAt: '2026-12-23T09:00:00Z', item: { kind: 'feature', id: 'f-20', code: 'F-20' }, via: { kind: 'mcp', keyName: 'Dev laptop' } })
    ];
    const mixedItems = [
      makeEntry({ id: 'm1', occurredAt: '2026-12-23T10:10:00Z', via: { kind: 'mcp', keyName: 'Dev laptop' } }),
      makeEntry({ id: 'm2', occurredAt: '2026-12-23T10:10:00Z', via: null, changes: [{ field: 'priority', oldValue: 'low', newValue: 'high' }] }),
      makeEntry({ id: 'm3', occurredAt: '2026-12-23T10:05:00Z', via: { kind: 'mcp', keyName: 'CI bot' }, actor: null, cause: 'user' })
    ];

    const soleApi = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items: soleItems, nextCursor: null } })
    });
    const soleRes = await handleWhatChanged(soleApi.deps, { project: 'PPH01' });
    expect(getToolText(soleRes).split('\n')).toEqual([
      '2026-12-23 (UTC) | all by Nora Lind (via MCP: Dev laptop)',
      '09:10|F-19|status ready -> inProgress',
      '09:00|F-20|status ready -> inProgress'
    ]);

    const mixedApi = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items: mixedItems, nextCursor: null } })
    });
    const mixedRes = await handleWhatChanged(mixedApi.deps, { project: 'PPH01' });
    expect(getToolText(mixedRes).split('\n')).toEqual([
      '2026-12-23 (UTC)',
      '10:10|Nora Lind (via MCP: Dev laptop)|F-19|status ready -> inProgress',
      '10:10|Nora Lind|F-19|priority low -> high',
      '10:05|via MCP: CI bot|F-19|status ready -> inProgress'
    ]);
  });

  it('FR_10_10_sanitizes_pipes_and_line_breaks_without_losing_content', async () => {
    const items = [
      makeEntry({
        id: 'e1',
        occurredAt: '2026-12-23T12:00:00Z',
        actor: { userId: 'u-1', displayName: 'Nora | Lind\nPM' },
        item: { kind: 'feature', id: 'f-1', code: null, name: 'Billing|v2\r\nExport' },
        changes: [{ field: 'note', oldValue: 'line1|line2\nline3', newValue: 'alpha\r\nbeta | gamma' }],
        via: { kind: 'mcp', keyName: 'Home|Desk\nKey' }
      }),
      makeEntry({
        id: 'e2',
        occurredAt: '2026-12-23T11:50:00Z',
        entryKind: 'personAdded',
        actor: { userId: 'u-2', displayName: 'Devon Park' },
        person: { id: 'p-1', name: 'Mina | Sato\nQA' },
        item: { kind: 'project', id: 'p-0', code: 'PPH01' },
        changes: []
      }),
      makeEntry({
        id: 'e3',
        occurredAt: '2026-12-23T11:40:00Z',
        entryKind: 'change',
        actor: null,
        cause: 'engine',
        causeText: 'because F-12\nmoved | late',
        item: { kind: 'feature', id: 'f-2', code: 'F-2' },
        changes: []
      })
    ];

    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items, nextCursor: null } })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01' });
    expect(res.isError).toBeUndefined();
    expect(getToolText(res).split('\n')).toEqual([
      '2026-12-23 (UTC)',
      '12:00|Nora Lind PM (via MCP: Home Desk Key)|Billing v2 Export|note line1 line2 line3 -> alpha beta gamma',
      '11:50|Devon Park|PPH01|personAdded Mina Sato QA',
      '11:40|engine|F-2|change because F-12 moved late'
    ]);
  });

  it('FR_10_10_redacts_secret_key_and_handles_empty_list', async () => {
    const key = makeKey('u02r');
    const apiSecret = await startFakeS09Api(servers, {
      key,
      onListActivity: () => ({
        status: 200,
        body: { items: [makeEntry({ id: 's1', occurredAt: '2026-12-23T12:00:00Z', changes: [{ field: 'note', oldValue: '-', newValue: `leaked ${key}` }] })], nextCursor: null }
      })
    });
    expect(getToolText(await handleWhatChanged(apiSecret.deps, { project: 'PPH01' }))).not.toContain(key);

    const apiEmpty = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: { items: [], nextCursor: null } })
    });
    expect(getToolText(await handleWhatChanged(apiEmpty.deps, { project: 'PPH01' }))).toBe('0 changes');
  });

  it('MC_AC34_s01_activity_fixture_fits_job_3_budget_with_50_entries_and_cursor', async () => {
    const { deps } = await startFakeS09Api(servers, {
      onListActivity: () => ({ status: 200, body: activityFixture })
    });

    const res = await handleWhatChanged(deps, { project: 'PPH01', since: 3 });
    expect(res.isError).toBeUndefined();
    const text = getToolText(res);
    const lines = text.split('\n');
    expect(lines[0]).toBe('2026-02-12 (UTC)');
    expect(lines[lines.length - 1]).toContain('10 more');
    expect(lines[lines.length - 1]).toContain('cursor-page-2-token');
    expect(text.length).toBeLessThanOrEqual(3_077);
  });
});
