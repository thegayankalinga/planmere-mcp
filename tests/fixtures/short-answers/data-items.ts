// FR-10, MC-AC27, MC-AC28
import type { components } from '../../../src/api/schema.d.ts';

type MyWorkspacesResponse = components['schemas']['MyWorkspacesResponse'];
type ProjectSummaryItem = components['schemas']['ProjectSummaryItem'];
type ProjectListResponse = Omit<components['schemas']['ProjectListResponse'], 'items'> & {
  items: ProjectSummaryItem[];
};
type FeatureItem = components['schemas']['FeatureItem'];
type FeatureListResponse = Omit<components['schemas']['FeatureListResponse'], 'items'> & {
  items: FeatureItem[];
};
type TaskItem = components['schemas']['TaskItem'];
type TaskListResponse = Omit<components['schemas']['TaskListResponse'], 'items'> & {
  items: TaskItem[];
};
type AllowedAction = components['schemas']['AllowedAction'];

function uuid(group: number, n: number): string {
  const g = group.toString(16).padStart(4, '0');
  const tail = n.toString(16).padStart(12, '0');
  return `01950000-${g}-7000-8000-${tail}`;
}

export function standardAllowedActions(actions: readonly string[]): AllowedAction[] {
  return actions.map((action) => ({
    action,
    allowed: true,
    reasonCode: null,
    reason: null
  }));
}

export const IDS = {
  wsNorthgate: uuid(1, 1),
  wsHarborline: uuid(1, 2),
  projLumen: uuid(2, 1),
  projFieldDispatch: uuid(2, 2),
  projFleetRenewal: uuid(2, 3),
  relV12: uuid(3, 1),
  relV13: uuid(3, 2),
  grpCore: uuid(4, 1),
  personDevon: uuid(5, 1),
  personMina: uuid(5, 2),
  personTariq: uuid(5, 3),
  personNora: uuid(5, 4)
} as const;

export const workspacesFixture: MyWorkspacesResponse = {
  items: [
    {
      id: IDS.wsNorthgate,
      name: 'Northgate Studio',
      initial: 'N',
      colour: 'teal',
      role: 'admin',
      status: 'active',
      isBillingOwner: true,
      memberCount: 6,
      needsYouCount: 1,
      version: 4
    },
    {
      id: IDS.wsHarborline,
      name: 'Harborline Ops',
      initial: 'H',
      colour: 'slate',
      role: 'member',
      status: 'active',
      isBillingOwner: false,
      memberCount: 4,
      needsYouCount: 0,
      version: 2
    }
  ]
};

function makeProject(
  id: string,
  code: string,
  name: string,
  description: string,
  status: ProjectSummaryItem['status'],
  targetEnd: string
): ProjectSummaryItem {
  return {
    id, code, name, description, status, statusReason: null, archived: false, program: null,
    currency: 'GBP', plannedStart: '2026-01-05', targetEnd, plannedFinish: targetEnd,
    expectedFinish: targetEnd, actualFinish: null, workingDaysLeft: 28,
    createdOn: '2026-01-02', updatedOn: '2026-02-10',
    health: { colour: 'green', firstReason: null },
    allowedActions: standardAllowedActions(['edit', 'archive', 'delete', 'managePeople']),
    version: 3
  };
}

export const projectsNorthgateFixture: ProjectListResponse = {
  items: [
    makeProject(IDS.projLumen, 'LMN01', 'Lumen Portal', 'Customer portal refresh', 'inProgress', '2026-04-30'),
    makeProject(IDS.projFieldDispatch, 'OPS04', 'Field Dispatch', 'Dispatch routing revamp', 'inProgress', '2026-05-15')
  ],
  nextCursor: null
};

export const projectsHarborlineFixture: ProjectListResponse = {
  items: [
    makeProject(IDS.projFleetRenewal, 'OPS04', 'Fleet Renewal', 'Vehicle inspection schedule', 'planning', '2026-06-30')
  ],
  nextCursor: null
};

const IDEA_NAMES: readonly string[] = [
  'Batch export for weekly snapshots',
  'Saved filter presets per team',
  'Keyboard shortcut cheat sheet',
  'Compact print view for roadmaps',
  'Holiday calendar CSV import',
  'Draft banner on unsaved notes',
  'Quick jump to linked release',
  'Warn when task due date is weekend',
  'Show last editor on track row',
  'Bulk clear dates for dropped items',
  'Copy shareable anchor for headings',
  'Archive unused custom tags',
  'Pin release note template',
  'Collapse completed groups by default',
  'Highlight overdue review column',
  'Group activity entries by day',
  'Remember last sort option locally',
  'Show working days between dates'
];

function makeBaseFeature(n: number, code: string, name: string, status: FeatureItem['status']): FeatureItem {
  return {
    id: uuid(10, n),
    code,
    name,
    length: status === 'backlog' ? null : 6,
    link: null,
    internalOnly: false,
    groupId: status === 'backlog' ? null : IDS.grpCore,
    releaseId: status === 'backlog' ? null : IDS.relV12,
    moduleIds: [],
    criteriaTotal: status === 'backlog' ? 0 : 4,
    criteriaMet: status === 'backlog' ? 0 : 2,
    status,
    statusReason: null,
    statusPinned: false,
    startPin: null,
    actualStart: null,
    completionDate: null,
    plannedStart: null,
    plannedFinish: null,
    expectedStart: null,
    expectedFinish: null,
    float: null,
    isCritical: false,
    cannotBeMet: false,
    slip: null,
    lateStartDays: null,
    percentDone: 0,
    suggestedLength: null,
    waitingFor: [],
    health: { colour: 'none', firstReason: null },
    effectiveRelease: null,
    milestones: [],
    warnings: [],
    drift: null,
    createdOn: '2026-01-10',
    updatedOn: '2026-02-12',
    allowedActions: standardAllowedActions(['edit', 'moveToPlan', 'changeStatus', 'delete']),
    version: 1
  };
}

export const backlogIdeasFixture: FeatureListResponse = {
  items: IDEA_NAMES.map((name, idx) =>
    makeBaseFeature(idx + 1, `F-${String(idx + 1).padStart(2, '0')}`, name, 'backlog')
  ),
  nextCursor: null,
  groupBy: null,
  groupCounts: [{ groupKey: 'backlog', count: IDEA_NAMES.length }],
  matchCount: IDEA_NAMES.length,
  totalCount: IDEA_NAMES.length
};

const relV12Ref = {
  release: { kind: 'release' as const, id: IDS.relV12, code: 'R-01', name: '1.2' },
  source: 'direct' as const
};

export const planFeaturesFixture: FeatureListResponse = {
  items: [
    {
      ...makeBaseFeature(19, 'F-19', 'Self-service invoice downloads', 'inProgress'),
      actualStart: '2026-02-02', plannedStart: '2026-02-02', plannedFinish: '2026-02-13',
      expectedStart: '2026-02-02', expectedFinish: '2026-02-13',
      float: 2, percentDone: 55, health: { colour: 'green', firstReason: null },
      effectiveRelease: relV12Ref, version: 8
    },
    {
      ...makeBaseFeature(20, 'F-20', 'Regional tax summary table', 'inProgress'),
      actualStart: '2026-02-01', plannedStart: '2026-02-01', plannedFinish: '2026-02-12',
      expectedStart: '2026-02-01', expectedFinish: '2026-02-18',
      float: -4, isCritical: true, slip: 4, percentDone: 40,
      health: { colour: 'amber', firstReason: 'Expected finish 4 working days past planned finish.' },
      effectiveRelease: relV12Ref, version: 5
    },
    {
      ...makeBaseFeature(21, 'F-21', 'Automated meter reading sync', 'blocked'),
      statusReason: 'Waiting on staging certificate renewal',
      plannedStart: '2026-02-10', plannedFinish: '2026-02-20',
      expectedStart: '2026-02-17', expectedFinish: '2026-02-27', slip: 5,
      waitingFor: [{
        reasonKind: 'blockingTask',
        item: { kind: 'task', id: uuid(20, 3), code: 'T-03', name: 'Renew staging TLS certificate' },
        trackName: 'Backend', text: 'Blocked by open task T-03.'
      }],
      health: { colour: 'red', firstReason: 'Blocked by T-03: Renew staging TLS certificate.' },
      effectiveRelease: relV12Ref, version: 6
    },
    {
      ...makeBaseFeature(22, 'F-22', 'Partner webhook retry queue', 'ready'),
      plannedStart: '2026-02-16', plannedFinish: '2026-02-25',
      expectedStart: '2026-02-16', expectedFinish: '2026-02-25', float: 3,
      health: { colour: 'green', firstReason: null },
      effectiveRelease: { release: { kind: 'release', id: IDS.relV13, code: 'R-02', name: '1.3' }, source: 'group' },
      version: 2
    },
    {
      ...makeBaseFeature(23, 'F-23', 'Audit trail filter drawer', 'inReview'),
      actualStart: '2026-01-28', plannedStart: '2026-01-28', plannedFinish: '2026-02-10',
      expectedStart: '2026-01-28', expectedFinish: '2026-02-11',
      float: 1, percentDone: 90, health: { colour: 'green', firstReason: null },
      effectiveRelease: relV12Ref, version: 9
    }
  ],
  nextCursor: null,
  groupBy: null,
  groupCounts: [{ groupKey: 'plan', count: 5 }],
  matchCount: 5,
  totalCount: 5
};

const TASK_SPECS: readonly {
  name: string;
  status: TaskItem['status'];
  due: string | null;
  person: { id: string; name: string } | null;
  linked: { id: string; code: string; name: string } | null;
  blocks?: boolean;
  isPrivate?: boolean;
}[] = [
  { name: 'Draft invoice PDF footer', status: 'open', due: '2026-02-14', person: { id: IDS.personDevon, name: 'Devon Park' }, linked: { id: uuid(10, 19), code: 'F-19', name: 'Self-service invoice downloads' } },
  { name: 'Verify VAT rounding examples', status: 'open', due: '2026-02-15', person: { id: IDS.personMina, name: 'Mina Sato' }, linked: { id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' } },
  { name: 'Renew staging TLS certificate', status: 'open', due: '2026-02-13', person: { id: IDS.personTariq, name: 'Tariq Bell' }, linked: { id: uuid(10, 21), code: 'F-21', name: 'Automated meter reading sync' }, blocks: true },
  { name: 'Confirm webhook timeout policy', status: 'open', due: '2026-02-18', person: { id: IDS.personNora, name: 'Nora Lind' }, linked: { id: uuid(10, 22), code: 'F-22', name: 'Partner webhook retry queue' } },
  { name: 'Review filter drawer focus order', status: 'open', due: '2026-02-14', person: { id: IDS.personMina, name: 'Mina Sato' }, linked: { id: uuid(10, 23), code: 'F-23', name: 'Audit trail filter drawer' } },
  { name: 'Prepare support handover note', status: 'open', due: '2026-02-20', person: { id: IDS.personDevon, name: 'Devon Park' }, linked: null, isPrivate: true },
  { name: 'Check CSV export header names', status: 'done', due: '2026-02-05', person: { id: IDS.personNora, name: 'Nora Lind' }, linked: { id: uuid(10, 19), code: 'F-19', name: 'Self-service invoice downloads' } },
  { name: 'Test retry backoff edge cases', status: 'open', due: '2026-02-19', person: { id: IDS.personTariq, name: 'Tariq Bell' }, linked: { id: uuid(10, 22), code: 'F-22', name: 'Partner webhook retry queue' } },
  { name: 'Update API guide examples', status: 'open', due: '2026-02-21', person: { id: IDS.personDevon, name: 'Devon Park' }, linked: { id: uuid(10, 19), code: 'F-19', name: 'Self-service invoice downloads' } },
  { name: 'Capture mobile viewport check', status: 'done', due: '2026-02-07', person: { id: IDS.personMina, name: 'Mina Sato' }, linked: { id: uuid(10, 23), code: 'F-23', name: 'Audit trail filter drawer' } },
  { name: 'Audit empty state wording', status: 'open', due: null, person: null, linked: null },
  { name: 'Benchmark bulk tax query', status: 'open', due: '2026-02-17', person: { id: IDS.personTariq, name: 'Tariq Bell' }, linked: { id: uuid(10, 20), code: 'F-20', name: 'Regional tax summary table' } },
  { name: 'Sign off staging smoke run', status: 'open', due: '2026-02-24', person: { id: IDS.personNora, name: 'Nora Lind' }, linked: { id: uuid(10, 21), code: 'F-21', name: 'Automated meter reading sync' } },
  { name: 'Archive old sandbox fixtures', status: 'done', due: '2026-02-04', person: { id: IDS.personDevon, name: 'Devon Park' }, linked: null }
];

export const tasksFixture: TaskListResponse = {
  items: TASK_SPECS.map((spec, idx): TaskItem => ({
    id: uuid(20, idx + 1),
    code: `T-${String(idx + 1).padStart(2, '0')}`,
    kind: 'normal',
    name: spec.name,
    notes: idx === 0 ? 'Include VAT number and billing address in footer.' : null,
    link: null,
    dueDate: spec.due,
    assignee: spec.person ? { kind: 'person', id: spec.person.id, code: null, name: spec.person.name } : null,
    linkedItem: spec.linked ? { kind: 'feature', id: spec.linked.id, code: spec.linked.code, name: spec.linked.name } : null,
    blocks: spec.blocks ?? false,
    private: spec.isPrivate ?? false,
    createdBy: { userId: IDS.personDevon, displayName: 'Devon Park' },
    status: spec.status,
    completionDate: spec.status === 'done' ? spec.due : null,
    overdueWorkingDays: idx === 2 ? 1 : 0,
    canGrantAssigneeAccess: false,
    actionKind: null,
    requestText: null,
    assigneeUsers: [],
    choices: [],
    answer: null,
    autoAnswerAt: null,
    createdOn: '2026-01-15',
    updatedOn: '2026-02-10',
    allowedActions: standardAllowedActions(['edit', 'complete', 'delete']),
    version: 2,
    needsAbout: null,
    group: null,
    groupPosition: null,
    taskGroup: null,
    steps: null,
    startsAfter: [],
    waitsFor: []
  })),
  nextCursor: null,
  groupCounts: [
    { groupKey: 'open', count: TASK_SPECS.filter((t) => t.status === 'open').length },
    { groupKey: 'done', count: TASK_SPECS.filter((t) => t.status === 'done').length }
  ],
  matchCount: TASK_SPECS.length,
  totalCount: TASK_SPECS.length
};
