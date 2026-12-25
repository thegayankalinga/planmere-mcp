// FR-10.11, FR-10.13, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { handleTickStep } from '../src/tools/tick-step.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import { getText, makeTaskItem, startFakeN03Api } from './helpers/n03-api.js';

describe('N03 tick_step tool (FR-10.11, FR-10.13, MC-AC32)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC32_N03_all_tools_including_tick_step_fit_under_20000_with_expected_annotations', () => {
    const base = loadContractEverydayOps();
    const activity = loadContractOp('listProjectActivity');
    const upNext = loadContractOp('getMyUpNext');
    const tickOp = loadContractOp('tickTaskStep');
    expect(tickOp).toBeDefined();

    const everyday = buildEverydayTools([
      ...base,
      ...(activity ? [activity] : []),
      ...(upNext ? [upNext] : []),
      tickOp!
    ]);
    const tool = everyday.find((t) => t.name === 'tick_step');
    expect(tool).toBeDefined();
    expect(tool?.description).toBe('Tick or untick a step of a task.');
    expect(tool?.annotations).toEqual({ destructiveHint: false, openWorldHint: false });

    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR_10_13_N03_hidden_when_server_lacks_tickTaskStep', async () => {
    const base = loadContractEverydayOps();
    const everyday = buildEverydayTools(base);
    expect(everyday.find((t) => t.name === 'tick_step')).toBeUndefined();

    const { deps } = await startFakeN03Api(servers, { includeTickStep: false });
    const res = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '1' });
    expect(res.isError).toBe(true);
    expect(getText(res)).toContain('tickTaskStep');
  });

  it('FR_10_13_N03_tick_by_number_text_case_insensitive_untick_and_all_done', async () => {
    let notes = [
      'Checklist:',
      '- [x] Fill in company name',
      '- [ ] Upload the company papers',
      '- [ ] Add the shop address',
      '- [ ] Add bank account',
      '- [ ] Review summary',
      '- [ ] Submit form'
    ].join('\n');

    const { deps, requests } = await startFakeN03Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ notes, steps: { total: 6, done: 1 } }) }),
      onTickStep: (raw) => {
        const body = raw as { line: number; lineText: string; checked: boolean };
        const lines = notes.split('\n');
        const idx = body.line - 1;
        expect(lines[idx]).toBe(body.lineText);
        lines[idx] = body.checked
          ? lines[idx]!.replace('- [ ] ', '- [x] ')
          : lines[idx]!.replace('- [x] ', '- [ ] ');
        notes = lines.join('\n');
        const doneCount = lines.filter((l) => l.startsWith('- [x] ')).length;
        return { status: 200, body: makeTaskItem({ notes, steps: { total: 6, done: doneCount } }) };
      }
    });

    const res1 = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '2' });
    expect(res1.isError).toBeUndefined();
    expect(getText(res1)).toBe(
      'T-31: ticked "Upload the company papers". 2 of 6. Next: Add the shop address'
    );
    expect(requests.at(-1)?.body).toEqual({
      line: 3,
      lineText: '- [ ] Upload the company papers',
      checked: true
    });

    const res2 = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: 'SHOP ADDRESS' });
    expect(res2.isError).toBeUndefined();
    expect(getText(res2)).toBe('T-31: ticked "Add the shop address". 3 of 6. Next: Add bank account');

    const res3 = await handleTickStep(deps, {
      project: 'MBA01',
      item: 'T-31',
      step: 'Upload the company papers',
      done: false
    });
    expect(res3.isError).toBeUndefined();
    expect(getText(res3)).toBe(
      'T-31: unticked "Upload the company papers". 2 of 6. Next: Upload the company papers'
    );

    // Tick remaining to reach 6 of 6
    notes = [
      '- [x] Fill in company name',
      '- [x] Upload the company papers',
      '- [x] Add the shop address',
      '- [x] Add bank account',
      '- [x] Review summary',
      '- [ ] Submit form'
    ].join('\n');
    const resDone = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '6' });
    expect(resDone.isError).toBeUndefined();
    expect(getText(resDone)).toBe('T-31: ticked "Submit form". 6 of 6. The task is still open.');
  });

  it('FR_10_13_N03_step_whose_text_is_a_number', async () => {
    const notes = ['- [ ] 42', '- [ ] 2', '- [ ] Upload papers'].join('\n');
    const { deps, requests } = await startFakeN03Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ notes, steps: { total: 3, done: 0 } }) }),
      onTickStep: (raw) => {
        const body = raw as { line: number; lineText: string; checked: boolean };
        const updated = notes.split('\n');
        updated[body.line - 1] = updated[body.line - 1]!.replace('- [ ] ', '- [x] ');
        return { status: 200, body: makeTaskItem({ notes: updated.join('\n'), steps: { total: 3, done: 1 } }) };
      }
    });

    // "42" is outside 1..3, so it matches step 1 by text
    const res42 = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '42' });
    expect(res42.isError).toBeUndefined();
    expect(requests.at(-1)?.body).toEqual({ line: 1, lineText: '- [ ] 42', checked: true });
    expect(getText(res42)).toBe('T-31: ticked "42". 1 of 3. Next: 2');

    // "2" is inside 1..3, so it picks step 2 by 1-based number
    const res2 = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '2' });
    expect(res2.isError).toBeUndefined();
    expect(requests.at(-1)?.body).toEqual({ line: 2, lineText: '- [ ] 2', checked: true });
    expect(getText(res2)).toBe('T-31: ticked "2". 1 of 3. Next: 42');
  });

  it('FR_10_13_N03_same_text_twice_is_ambiguous_and_saves_nothing', async () => {
    const notes = ['- [ ] Upload papers', '- [ ] Upload papers', '- [x] Send email'].join('\n');
    const { deps, requests } = await startFakeN03Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ notes, steps: { total: 3, done: 1 } }) })
    });

    const ambRes = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: 'upload' });
    expect(ambRes.isError).toBe(true);
    const ambText = getText(ambRes);
    expect(ambText).toContain('1.');
    expect(ambText).toContain('2.');
    expect(ambText).toContain('Upload papers');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    const noneRes = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: 'missing' });
    expect(noneRes.isError).toBe(true);
    const noneText = getText(noneRes);
    expect(noneText).toContain('1.');
    expect(noneText).toContain('3.');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('FR_10_13_N03_task_without_steps_saves_nothing', async () => {
    const notes = 'Plain notes only.\n```\n- [ ] Fenced code block step\n```';
    const { deps, requests } = await startFakeN03Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ notes, steps: null }) })
    });

    const res = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '1' });
    expect(res.isError).toBe(true);
    expect(getText(res)).toContain('no steps');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('FR_10_13_N03_indented_steps_fenced_blocks_and_exact_spaces_crlf', async () => {
    const notes = [
      '```md',
      '- [ ] Ignored in backticks',
      '```',
      '~~~',
      '- [ ] Ignored in tildes',
      '~~~',
      '\t- [X] Tab done',
      '  - [ ] Indented step  '
    ].join('\r\n');

    const { deps, requests } = await startFakeN03Api(servers, {
      onGetTask: () => ({ status: 200, body: makeTaskItem({ notes, steps: { total: 2, done: 1 } }) }),
      onTickStep: (raw) => {
        const body = raw as { line: number; lineText: string; checked: boolean };
        expect(body.line).toBe(8);
        // Trailing \r from \r\n is stripped as server expects, while leading & trailing spaces stay exact
        expect(body.lineText).toBe('  - [ ] Indented step  ');
        expect(body.checked).toBe(true);
        const updated = notes.replace('  - [ ] Indented step  ', '  - [x] Indented step  ');
        return { status: 200, body: makeTaskItem({ notes: updated, steps: { total: 2, done: 2 } }) };
      }
    });

    const res = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '2' });
    expect(res.isError).toBeUndefined();
    expect(getText(res)).toBe('T-31: ticked "Indented step". 2 of 2. The task is still open.');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('FR_10_13_N03_conflict_409_step_changed_rereads_once_and_handles_unique_vs_changed', async () => {
    // Case 1: line moved while somebody edited notes; same text still appears once -> retry succeeds
    let getCount = 0;
    let postCount = 0;
    const initialNotes = '- [ ] First\n- [ ] Upload papers\n- [ ] Last';
    const movedNotes = 'Inserted header\n- [ ] First\n- [ ] Upload papers\n- [ ] Last';
    const finalNotes = 'Inserted header\n- [ ] First\n- [x] Upload papers\n- [ ] Last';

    const { deps: depsMoved, requests: reqsMoved } = await startFakeN03Api(servers, {
      onGetTask: () => {
        getCount += 1;
        return { status: 200, body: makeTaskItem({ notes: getCount === 1 ? initialNotes : movedNotes }) };
      },
      onTickStep: () => {
        postCount += 1;
        if (postCount === 1) {
          return {
            status: 409,
            body: { code: 'step_changed', title: 'Step changed', status: 409 }
          };
        }
        return { status: 200, body: makeTaskItem({ notes: finalNotes, steps: { total: 3, done: 1 } }) };
      }
    });

    const okRes = await handleTickStep(depsMoved, { project: 'MBA01', item: 'T-31', step: '2' });
    expect(okRes.isError).toBeUndefined();
    expect(getText(okRes)).toBe('T-31: ticked "Upload papers". 1 of 3. Next: First');
    const movedPosts = reqsMoved.filter((r) => r.method === 'POST');
    expect(movedPosts).toHaveLength(2);
    expect(movedPosts[1]?.body).toEqual({ line: 3, lineText: '- [ ] Upload papers', checked: true });

    // Case 2: somebody reworded the step -> re-read sees 0 matches -> aborts and lists current steps
    let getCount2 = 0;
    const { deps: depsReworded, requests: reqsReworded } = await startFakeN03Api(servers, {
      onGetTask: () => {
        getCount2 += 1;
        const notes = getCount2 === 1 ? '- [ ] Upload papers\n- [ ] Last' : '- [ ] Upload signed papers\n- [ ] Last';
        return { status: 200, body: makeTaskItem({ notes }) };
      },
      onTickStep: () => ({
        status: 409,
        body: { code: 'step_changed', title: 'Step changed', status: 409 }
      })
    });

    const errReworded = await handleTickStep(depsReworded, { project: 'MBA01', item: 'T-31', step: '1' });
    expect(errReworded.isError).toBe(true);
    expect(reqsReworded.filter((r) => r.method === 'POST')).toHaveLength(1);
    const rewordedText = getText(errReworded);
    expect(rewordedText).toContain('Upload signed papers');
    expect(rewordedText).toContain('1.');

    // Case 3: somebody duplicated the step -> re-read sees 2 matches -> aborts and lists current steps
    let getCount3 = 0;
    const { deps: depsDup, requests: reqsDup } = await startFakeN03Api(servers, {
      onGetTask: () => {
        getCount3 += 1;
        const notes = getCount3 === 1 ? '- [ ] Upload papers' : '- [ ] Upload papers\n- [ ] Upload papers';
        return { status: 200, body: makeTaskItem({ notes }) };
      },
      onTickStep: () => ({
        status: 409,
        body: { code: 'step_changed', title: 'Step changed', status: 409 }
      })
    });

    const errDup = await handleTickStep(depsDup, { project: 'MBA01', item: 'T-31', step: '1' });
    expect(errDup.isError).toBe(true);
    expect(reqsDup.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(getText(errDup)).toContain('2.');
  });

  it('FR_10_13_N03_detail_full_returns_compact_json_and_redacts_secrets', async () => {
    let secretKey = '';
    const { deps, key } = await startFakeN03Api(servers, {
      onGetTask: () => ({
        status: 200,
        body: makeTaskItem({ notes: `- [ ] Rotate ${secretKey} token`, steps: { total: 1, done: 0 } })
      }),
      onTickStep: () => ({
        status: 200,
        body: makeTaskItem({ notes: `- [x] Rotate ${secretKey} token`, steps: { total: 1, done: 1 } })
      })
    });
    secretKey = key;

    const shortRes = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '1' });
    expect(shortRes.isError).toBeUndefined();
    expect(getText(shortRes)).not.toContain(key);
    expect(getText(shortRes)).toContain('[REDACTED]');

    const fullRes = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '1', detail: 'full' });
    expect(fullRes.isError).toBeUndefined();
    const fullText = getText(fullRes);
    expect(fullText).not.toContain(key);
    expect(fullText).not.toContain('\n');
    const parsed = JSON.parse(fullText) as { notes: string };
    expect(parsed.notes).toContain('[REDACTED]');

    const badArg = await handleTickStep(deps, { project: 'MBA01', item: 'T-31', step: '1', extra: true });
    expect(badArg.isError).toBe(true);
  });
});
