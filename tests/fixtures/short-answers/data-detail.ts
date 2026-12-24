// FR-10, MC-AC29, MC-AC30, MC-AC31
import type { components } from '../../../src/api/schema.d.ts';
import { IDS, planFeaturesFixture, standardAllowedActions } from './data-items.js';

type FeatureDetail = components['schemas']['FeatureDetail'];
type FeatureSpec = components['schemas']['FeatureSpec'];
type ActivityEntry = components['schemas']['ActivityEntry'];
type ActivityListResponse = Omit<components['schemas']['ActivityListResponse'], 'items'> & {
  items: ActivityEntry[];
};
type ChangePreview = components['schemas']['ChangePreview'];

function uuid(group: number, n: number): string {
  const g = group.toString(16).padStart(4, '0');
  const tail = n.toString(16).padStart(12, '0');
  return `01950000-${g}-7000-8000-${tail}`;
}

const TRACK_DEFS: readonly {
  name: string;
  level: FeatureDetail['tracksSummary'][number]['level'];
  label: string;
  person: { id: string; name: string };
  hours: number;
  start: string;
  end: string;
  done: string | null;
}[] = [
  { name: 'Discovery', level: 'done', label: 'Done', person: { id: IDS.personNora, name: 'Nora Lind' }, hours: 6, start: '2026-01-20', end: '2026-01-22', done: '2026-01-22' },
  { name: 'Design', level: 'done', label: 'Done', person: { id: IDS.personMina, name: 'Mina Sato' }, hours: 8, start: '2026-01-23', end: '2026-01-27', done: '2026-01-27' },
  { name: 'Backend', level: 'inProgress', label: 'In progress', person: { id: IDS.personTariq, name: 'Tariq Bell' }, hours: 16, start: '2026-02-02', end: '2026-02-09', done: null },
  { name: 'Frontend', level: 'inProgress', label: 'In progress', person: { id: IDS.personMina, name: 'Mina Sato' }, hours: 12, start: '2026-02-04', end: '2026-02-11', done: null },
  { name: 'QA', level: 'notStarted', label: 'Not started', person: { id: IDS.personNora, name: 'Nora Lind' }, hours: 8, start: '2026-02-10', end: '2026-02-12', done: null },
  { name: 'Docs', level: 'notStarted', label: 'Not started', person: { id: IDS.personDevon, name: 'Devon Park' }, hours: 4, start: '2026-02-11', end: '2026-02-13', done: null },
  { name: 'Rollout', level: 'notStarted', label: 'Not started', person: { id: IDS.personDevon, name: 'Devon Park' }, hours: 3, start: '2026-02-13', end: '2026-02-13', done: null }
];

const baseF19 = planFeaturesFixture.items[0];
if (!baseF19) {
  throw new Error('Expected base feature F-19 in planFeaturesFixture');
}

export const featureWithTracksFixture: FeatureDetail = {
  ...baseF19,
  warnings: [
    {
      code: 'pin_breaks_link',
      text: 'Rollout starts before QA finishes if QA slips past 12 Feb.',
      items: [{ kind: 'feature', id: baseF19.id, code: 'F-19', name: baseF19.name }]
    }
  ],
  tracksSummary: TRACK_DEFS.map((t, idx) => ({
    trackId: uuid(30, idx + 1),
    trackName: t.name,
    mustBeDoneBeforeReady: idx < 2,
    level: t.level,
    label: t.label,
    person: { kind: 'person', id: t.person.id, code: null, name: t.person.name },
    hours: t.hours,
    plannedStart: t.start,
    plannedEnd: t.end,
    actualStart: t.level === 'notStarted' ? null : t.start,
    actualDone: t.done,
    since: t.level === 'inProgress' ? t.start : null,
    blockedNote: null,
    blockedBy: null,
    version: idx + 1
  })),
  linkedTaskCount: 3,
  openBlockingTaskCount: 0,
  linkedDependencyCount: 1,
  openDependencyCount: 0,
  linksIn: [],
  linksOut: [
    {
      id: uuid(50, 1),
      from: { kind: 'feature', id: baseF19.id, code: 'F-19', name: baseF19.name },
      to: { kind: 'feature', id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' },
      type: 'FS',
      lagDays: 0,
      allowedActions: standardAllowedActions(['edit', 'delete']),
      version: 1
    }
  ],
  specUpdatedAt: '2026-02-11T09:15:00Z',
  specUpdatedBy: { userId: IDS.personDevon, displayName: 'Devon Park' },
  allowedActions: standardAllowedActions(['edit', 'changeStatus', 'updateTrack', 'delete'])
};

function buildTwentyThousandCharRequirements(): string {
  const sections: string[] = [
    '## Overview',
    'Customers download monthly invoices directly from the portal without emailing support.',
    '',
    '## Rules',
    'Each invoice keeps its original issue date, currency, and tax breakdown even if profile details change later.',
    '```markdown',
    '## Not a heading inside code fence',
    '```',
    '',
    '## Rules',
    'Downloads require an active billing role on the workspace and log the member display name.',
    'UNIQUE_SPEC_LINE: Retain downloadable PDF links for 7 years from issue date.',
    '',
    '## Edge cases'
  ];
  const repeatedParagraph =
    'When a credit note adjusts an earlier invoice, keep both documents linked side by side with clear totals, currency symbols, and tax lines. Show a plain-text fallback when a PDF is still rendering, and allow the user to retry without duplicating the request. ';
  let body = sections.join('\n') + '\n';
  let idx = 1;
  while (body.length < 19_900) {
    body += `\n### Case ${idx}\n${repeatedParagraph}`;
    idx += 1;
  }
  const target = 20_000;
  if (body.length > target) {
    return body.slice(0, target);
  }
  return body + 'x'.repeat(target - body.length);
}

export const featureSpecFixture: FeatureSpec = {
  goal: 'Let billing owners download past invoices in one click.',
  criteria: [
    '- [x] PDF lists invoice number, date, currency, and VAT breakdown.',
    '- [ ] Non-billing members receive a clear read-only message.',
    '- [ ] Credit notes link back to the original invoice.'
  ].join('\n'),
  requirements: buildTwentyThousandCharRequirements(),
  references: [
    { url: 'https://example.invalid/docs/invoicing', title: 'Invoice layout guide' },
    { url: 'https://example.invalid/docs/tax-codes', title: 'Regional tax table' }
  ],
  versions: {
    goal: 2,
    criteria: 3,
    requirements: 5,
    references: 1
  },
  criteriaTotal: 3,
  criteriaMet: 1,
  moduleProgress: [],
  updatedAt: '2026-02-11T09:15:00Z',
  updatedBy: { userId: IDS.personDevon, displayName: 'Devon Park' }
};

function makeActivityEntry(idx: number): ActivityEntry {
  const n = idx + 1;
  const hour = String(8 + (idx % 10)).padStart(2, '0');
  const minute = String((idx * 7) % 60).padStart(2, '0');
  const day = String(12 - Math.floor(idx / 20)).padStart(2, '0');
  const isMcp = idx % 3 === 0;
  const isEngine = idx % 10 === 9;
  const featureNum = 19 + (idx % 5);
  return {
    id: uuid(40, n),
    occurredAt: `2026-02-${day}T${hour}:${minute}:00Z`,
    entryKind: idx % 5 === 0 ? 'statusMove' : 'change',
    cause: isEngine ? 'engine' : 'user',
    actor: isEngine ? null : { userId: IDS.personDevon, displayName: 'Devon Park' },
    person: null,
    causeText: isEngine ? 'Dependency date moved forward' : null,
    item: {
      kind: 'feature',
      id: uuid(10, featureNum),
      code: `F-${featureNum}`,
      name: `Feature ${featureNum}`
    },
    changes: [
      {
        field: idx % 5 === 0 ? 'status' : 'expectedFinish',
        oldValue: idx % 5 === 0 ? 'ready' : '2026-02-12',
        newValue: idx % 5 === 0 ? 'inProgress' : '2026-02-14'
      }
    ],
    knockOnCount: isEngine ? 2 : 0,
    via: isMcp ? { kind: 'mcp', keyName: 'Dev laptop' } : null
  };
}

export const activityFixture: ActivityListResponse = {
  items: Array.from({ length: 60 }, (_v, idx) => makeActivityEntry(idx)),
  nextCursor: 'cursor-page-2-token',
  keptDays: 90
};

export const changePreviewFixture: ChangePreview = {
  basedOnVersion: 42,
  moves: [
    {
      item: { kind: 'feature', id: uuid(10, 19), code: 'F-19', name: 'Self-service invoice downloads' },
      oldPlannedStart: '2026-02-02',
      newPlannedStart: '2026-02-02',
      plannedStartShift: 0,
      oldPlannedFinish: '2026-02-13',
      newPlannedFinish: '2026-02-16',
      plannedFinishShift: 1,
      oldExpectedStart: '2026-02-02',
      newExpectedStart: '2026-02-02',
      expectedStartShift: 0,
      oldExpectedFinish: '2026-02-13',
      newExpectedFinish: '2026-02-16',
      expectedFinishShift: 1
    },
    {
      item: { kind: 'feature', id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' },
      oldPlannedStart: '2026-02-01',
      newPlannedStart: '2026-02-01',
      plannedStartShift: 0,
      oldPlannedFinish: '2026-02-12',
      newPlannedFinish: '2026-02-18',
      plannedFinishShift: 4,
      oldExpectedStart: '2026-02-01',
      newExpectedStart: '2026-02-01',
      expectedStartShift: 0,
      oldExpectedFinish: '2026-02-18',
      newExpectedFinish: '2026-02-20',
      expectedFinishShift: 2
    },
    {
      item: { kind: 'feature', id: uuid(10, 22), code: 'F-22', name: 'Partner webhook retry queue' },
      oldPlannedStart: '2026-02-16',
      newPlannedStart: '2026-02-18',
      plannedStartShift: 2,
      oldPlannedFinish: '2026-02-25',
      newPlannedFinish: '2026-02-27',
      plannedFinishShift: 2,
      oldExpectedStart: '2026-02-16',
      newExpectedStart: '2026-02-18',
      expectedStartShift: 2,
      oldExpectedFinish: '2026-02-25',
      newExpectedFinish: '2026-02-27',
      expectedFinishShift: 2
    }
  ],
  pinnedItems: [],
  statusChanges: [
    {
      item: { kind: 'feature', id: uuid(10, 22), code: 'F-22', name: 'Partner webhook retry queue' },
      from: 'ready',
      to: 'waiting'
    }
  ],
  projectDates: {
    oldPlannedFinish: '2026-04-30',
    newPlannedFinish: '2026-05-04',
    oldExpectedFinish: '2026-04-30',
    newExpectedFinish: '2026-05-04'
  },
  otherProjects: [],
  questions: [
    {
      questionId: `pin_on_non_working_day:${uuid(10, 20)}:start`,
      kind: 'pin_on_non_working_day',
      text: 'F-20 is pinned to Sat 14 Feb, a non-working day. Move it or keep it?',
      items: [{ kind: 'feature', id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' }],
      choices: ['move_next_working_day', 'keep_pin']
    }
  ],
  warnings: [
    {
      code: 'pin_breaks_link',
      text: 'F-22 is pinned to 18 Feb, before F-20 finishes on 20 Feb.',
      items: [
        { kind: 'feature', id: uuid(10, 22), code: 'F-22', name: 'Partner webhook retry queue' },
        { kind: 'feature', id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' }
      ]
    }
  ]
};
