// FR-10.11, FR-10.13, MC-AC32, MC-AC34
import type { Server } from 'node:http';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { handleCreateTaskGroup } from '../src/tools/create-task-group.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { handleFinish } from '../src/tools/finish.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { handleTickStep } from '../src/tools/tick-step.js';
import { handleWhatIsNext } from '../src/tools/what-is-next.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { answerChars } from './helpers/answer-size.js';
import { loadContractEverydayOps, loadContractOp } from './helpers/contract-tools.js';
import { getText, startGuideApi } from './helpers/n05-api.js';

function callCost(tool: string, args: Record<string, unknown>, result: CallToolResult): number {
  return JSON.stringify({ tool, arguments: args }).length + answerChars(result);
}

describe('N05 close-out: all tools budget and end-to-end guide flow (FR-10.13, MC-AC32, MC-AC34)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  it('MC_AC32_N05_all_tools_fit_within_20000_characters', () => {
    const base = loadContractEverydayOps();
    const extras = ['listProjectActivity', 'getMyUpNext', 'tickTaskStep', 'createTaskGroup']
      .map((id) => loadContractOp(id))
      .filter((op): op is NonNullable<typeof op> => op !== undefined);
    const everyday = buildEverydayTools([...base, ...extras]);
    const allTools = [...everyday, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    const names = allTools.map((t) => t.name);
    expect(names).toContain('what_is_next');
    expect(names).toContain('tick_step');
    expect(names).toContain('create_task_group');
    expect(names).toContain('finish');
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);
  });

  it('FR_10_13_N05_e2e_guide_flow_beats_markdown_file_cost', async () => {
    const { deps } = await startGuideApi(servers);

    const createArgs = {
      project: 'MBA01',
      name: 'Release Apple Sign In',
      notes: 'Steps to ship Apple Sign In to production.',
      in_order: true,
      tasks: [
        {
          name: 'Prepare Apple service ID',
          notes: '- [ ] Register service ID in Apple Developer\n- [ ] Download private key file',
          needsAbout: 'min30'
        },
        {
          name: 'Configure redirect URLs',
          notes: '- [ ] Add production callback URL\n- [ ] Save client secret in server env',
          needsAbout: 'min30'
        },
        {
          name: 'Verify production login',
          notes: '- [ ] Sign in with test Apple account\n- [ ] Confirm session refresh works',
          needsAbout: 'min15'
        }
      ]
    };

    const r1 = await handleCreateTaskGroup(deps, createArgs);
    expect(r1.isError).toBeUndefined();
    expect(getText(r1)).toContain('T-30');
    expect(getText(r1)).toContain('T-31 | Prepare Apple service ID');
    expect(getText(r1)).toContain('T-32 | Configure redirect URLs');
    expect(getText(r1)).toContain('T-33 | Verify production login');

    const next1Args = { project: 'MBA01' };
    const r2 = await handleWhatIsNext(deps, next1Args);
    expect(r2.isError).toBeUndefined();
    expect(getText(r2)).toContain('T-31 | Prepare Apple service ID');
    expect(getText(r2)).not.toContain('T-32');

    const tickArgs = { project: 'MBA01', item: 'T-31', step: '1' };
    const r3 = await handleTickStep(deps, tickArgs);
    expect(r3.isError).toBeUndefined();
    expect(getText(r3)).toBe(
      'T-31: ticked "Register service ID in Apple Developer". 1 of 2. Next: Download private key file'
    );

    const finishArgs = { project: 'MBA01', item: 'T-31' };
    const r4 = await handleFinish(deps, finishArgs);
    expect(r4.isError).toBeUndefined();
    expect(getText(r4)).toContain('T-31 | done');

    const next2Args = { project: 'MBA01' };
    const r5 = await handleWhatIsNext(deps, next2Args);
    expect(r5.isError).toBeUndefined();
    expect(getText(r5)).toContain('T-32 | Configure redirect URLs');
    expect(getText(r5)).not.toContain('T-31');

    const planmereTotal =
      callCost('create_task_group', createArgs, r1) +
      callCost('what_is_next', next1Args, r2) +
      callCost('tick_step', tickArgs, r3) +
      callCost('finish', finishArgs, r4) +
      callCost('what_is_next', next2Args, r5);

    const mdPath = 'guides/release-apple-sign-in.md';
    const mdInitial = [
      '# Release Apple Sign In',
      'Steps to ship Apple Sign In to production. (In order)',
      '',
      '## 1. [ ] Prepare Apple service ID (30m)',
      '- [ ] Register service ID in Apple Developer',
      '- [ ] Download private key file',
      '',
      '## 2. [ ] Configure redirect URLs (30m)',
      '- [ ] Add production callback URL',
      '- [ ] Save client secret in server env',
      '',
      '## 3. [ ] Verify production login (15m)',
      '- [ ] Sign in with test Apple account',
      '- [ ] Confirm session refresh works'
    ].join('\n');
    const mdAfterTick = mdInitial.replace(
      '- [ ] Register service ID in Apple Developer',
      '- [x] Register service ID in Apple Developer'
    );
    const mdAfterDone = mdAfterTick.replace(
      '## 1. [ ] Prepare Apple service ID (30m)',
      '## 1. [x] Prepare Apple service ID (30m)'
    );

    const fileCost =
      JSON.stringify({ tool: 'write_file', arguments: { path: mdPath, content: mdInitial } }).length +
      `Wrote ${mdPath}`.length +
      JSON.stringify({ tool: 'read_file', arguments: { path: mdPath } }).length +
      mdInitial.length +
      JSON.stringify({
        tool: 'edit_file',
        arguments: {
          path: mdPath,
          old: '- [ ] Register service ID in Apple Developer',
          new: '- [x] Register service ID in Apple Developer'
        }
      }).length +
      `Edited ${mdPath}`.length +
      JSON.stringify({
        tool: 'edit_file',
        arguments: {
          path: mdPath,
          old: '## 1. [ ] Prepare Apple service ID (30m)',
          new: '## 1. [x] Prepare Apple service ID (30m)'
        }
      }).length +
      `Edited ${mdPath}`.length +
      JSON.stringify({ tool: 'read_file', arguments: { path: mdPath } }).length +
      mdAfterDone.length;

    expect(planmereTotal).toBeLessThan(fileCost);
  });
});
