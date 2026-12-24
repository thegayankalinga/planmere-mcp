// FR-10, MC-AC27

export const SHORT_FORM_TABLE = {
  feature: [
    'code',
    'status',
    'name',
    'expectedFinish',
    'effectiveRelease.release.name',
    'health.colour'
  ],
  task: [
    'code',
    'status',
    'name',
    'dueDate',
    'assignee.name',
    'linkedItem.code',
    'private'
  ],
  release: ['code', 'status', 'name', 'expectedDate', 'targetDate'],
  milestone: ['code', 'status', 'name', 'expectedDate', 'targetDate'],
  project: ['code', 'status', 'name', 'expectedFinish', 'targetEnd'],
  workspace: ['name', 'id'],
  group: ['code', 'name', 'expectedFinish', 'finish'],
  dependency: ['code', 'status', 'name', 'dueDate', 'linkedItem.code'],
  module: ['name', 'doneCount', 'featureCount'],
  person: ['status', 'name', 'jobRole.name', 'openTrackCount', 'openTaskCount'],
  activity: ['occurredAt', 'actor.displayName', 'via.keyName', 'item.code', 'entryKind', 'changes']
} as const;

export type ShortFormKind = keyof typeof SHORT_FORM_TABLE;
