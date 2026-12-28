// FR-10, MC-AC27
import { describe, expect, it } from 'vitest';
import { createToolSuccess } from '../src/tools/call.js';

function getText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.type === 'text' ? (result.content[0].text ?? '') : '';
}

describe('MF01 search short answer formatting', () => {
  it('FR_10_search_formats_project_feature_and_task_with_code_status_name_kind_and_project', () => {
    const payload = {
      items: [
        {
          item: {
            kind: 'project',
            id: '01950000-0000-7000-8000-000000010001',
            code: 'MBA01',
            name: 'Mobile Banking App'
          },
          project: null,
          program: {
            kind: 'program',
            id: '01950000-0000-7000-8000-000000010099',
            code: 'DBL01',
            name: 'Digital Banking Launch'
          },
          status: 'inProgress'
        },
        {
          item: {
            kind: 'feature',
            id: '01950000-0000-7000-8000-000000020012',
            code: 'F-12',
            name: 'Apple Sign In'
          },
          project: {
            kind: 'project',
            id: '01950000-0000-7000-8000-000000010001',
            code: 'MBA01',
            name: 'Mobile Banking App'
          },
          program: null,
          status: 'backlog'
        },
        {
          item: {
            kind: 'task',
            id: '01950000-0000-7000-8000-000000030042',
            code: 'T-42',
            name: 'Review App Store entitlements'
          },
          project: {
            kind: 'project',
            id: '01950000-0000-7000-8000-000000010001',
            code: 'MBA01',
            name: 'Mobile Banking App'
          },
          program: null,
          status: 'open'
        }
      ]
    };

    const result = createToolSuccess(payload, 200, [], 'short', 'searchWorkspaceGoTo');
    expect(getText(result)).toBe(
      [
        '3 items',
        'MBA01 | inProgress | Mobile Banking App | project',
        'F-12 | backlog | Apple Sign In | feature | MBA01',
        'T-42 | open | Review App Store entitlements | task | MBA01'
      ].join('\n')
    );
  });

  it('FR_10_search_sanitizes_pipe_and_line_breaks_in_name', () => {
    const payload = {
      items: [
        {
          item: {
            kind: 'feature',
            id: '01950000-0000-7000-8000-000000020013',
            code: 'F-13',
            name: 'Pay | Fast\nLine two\r\nLine three'
          },
          project: {
            kind: 'project',
            id: '01950000-0000-7000-8000-000000010001',
            code: 'MBA01',
            name: 'Mobile Banking App'
          },
          program: null,
          status: 'planned'
        }
      ]
    };

    const result = createToolSuccess(payload, 200, [], 'short', 'searchWorkspaceGoTo');
    expect(getText(result)).toBe(
      ['1 item', 'F-13 | planned | Pay Fast Line two Line three | feature | MBA01'].join('\n')
    );
  });

  it('FR_10_search_nothing_found_returns_0_items', () => {
    const result = createToolSuccess({ items: [] }, 200, [], 'short', 'searchWorkspaceGoTo');
    expect(getText(result)).toBe('0 items');
  });
});
