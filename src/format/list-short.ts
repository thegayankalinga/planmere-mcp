// FR-10, MC-AC27, MC-AC31
import { SHORT_FORM_TABLE, type ShortFormKind } from './short-table.js';

const LIST_ENVELOPE_KEYS = new Set([
  'items',
  'nextCursor',
  'totalCount',
  'matchCount',
  'groupBy',
  'groupCounts',
  'keptDays'
]);

const OPERATION_TO_KIND: ReadonlyMap<string, ShortFormKind> = new Map<string, ShortFormKind>([
  ['getMyWorkspaces', 'workspace'],
  ['listProjects', 'project'],
  ['listProgramProjects', 'project'],
  ['listFeatures', 'feature'],
  ['listReadyToShipFeatures', 'feature'],
  ['listBacklogFeatures', 'feature'],
  ['listProjectTasks', 'task'],
  ['listMyPrivateProjectTasks', 'task'],
  ['listProjectReleases', 'release'],
  ['listProjectMilestones', 'milestone'],
  ['listFeatureGroups', 'group'],
  ['listProjectDependencies', 'dependency'],
  ['listProjectModules', 'module'],
  ['listWorkspacePeople', 'person'],
  ['listProjectPeople', 'person'],
  ['listWorkspaceActivity', 'activity'],
  ['listProjectActivity', 'activity'],
  ['listProgramActivity', 'activity']
]);

const NOUNS: Readonly<Record<ShortFormKind | 'item', readonly [string, string]>> = {
  feature: ['feature', 'features'], task: ['task', 'tasks'], release: ['release', 'releases'],
  milestone: ['milestone', 'milestones'], project: ['project', 'projects'], workspace: ['workspace', 'workspaces'],
  group: ['group', 'groups'], dependency: ['dependency', 'dependencies'], module: ['module', 'modules'],
  person: ['person', 'people'], activity: ['activity entry', 'activity entries'], item: ['item', 'items']
};

const OTHER_DATE_KEYS: readonly string[] = [
  'dueDate', 'expectedFinish', 'expectedDate', 'targetDate', 'targetEnd',
  'finish', 'plannedFinish', 'occurredAt', 'createdOn', 'updatedOn'
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor ? descriptor.value : undefined;
}

function getPathValue(record: Record<string, unknown>, path: string): unknown {
  let current: unknown = record;
  for (const segment of path.split('.')) {
    if (!isPlainRecord(current)) {
      return undefined;
    }
    current = getOwn(current, segment);
  }
  return current;
}

function sanitizeCell(raw: string): string {
  return raw.replace(/\s*(?:\||\r?\n|\r)\s*/g, ' ').trim();
}

function asCell(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  if (typeof value === 'string') {
    return sanitizeCell(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

function formatChanges(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) {
    return '';
  }
  const parts: string[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const field = asCell(getOwn(entry, 'field'));
    const oldVal = asCell(getOwn(entry, 'oldValue'));
    const newVal = asCell(getOwn(entry, 'newValue'));
    if (field && oldVal && newVal) {
      parts.push(`${field}: ${oldVal} -> ${newVal}`);
    } else if (field && newVal) {
      parts.push(`${field}: -> ${newVal}`);
    } else if (field && oldVal) {
      parts.push(`${field}: ${oldVal} ->`);
    } else if (field) {
      parts.push(field);
    }
  }
  return parts.join(', ');
}

function joinParts(rawParts: readonly string[]): string {
  let end = rawParts.length;
  while (end > 0 && rawParts[end - 1] === '') {
    end -= 1;
  }
  const out: string[] = [];
  for (let i = 0; i < end; i += 1) {
    const part = rawParts[i] ?? '';
    out.push(part === '' ? '-' : part);
  }
  return out.join(' | ');
}

function detectKind(first: unknown, operationId?: string): ShortFormKind | 'item' {
  if (operationId !== undefined) {
    const mapped = OPERATION_TO_KIND.get(operationId);
    if (mapped !== undefined) {
      return mapped;
    }
  }
  if (!isPlainRecord(first)) {
    return 'item';
  }
  if ('occurredAt' in first && 'entryKind' in first) return 'activity';
  if ('isBillingOwner' in first && 'colour' in first && 'role' in first) return 'workspace';
  if ('waitingFor' in first || 'effectiveRelease' in first || 'criteriaTotal' in first) {
    return 'feature';
  }
  if ('dueDate' in first && 'private' in first && 'assignee' in first) return 'task';
  if ('targetEnd' in first && 'expectedFinish' in first && 'archived' in first) return 'project';
  if ('isFinal' in first && 'releasedOn' in first) return 'release';
  if ('achievedDate' in first && 'onPaceWindow' in first) return 'milestone';
  if ('moduleBreakdown' in first || 'trackBreakdown' in first) return 'group';
  if ('holdsBack' in first || 'resolvedDate' in first) return 'dependency';
  if ('doneCount' in first && 'featureCount' in first) return 'module';
  if ('openTrackCount' in first && 'openTaskCount' in first) return 'person';
  return 'item';
}

function firstNonEmpty(record: Record<string, unknown>, paths: readonly string[]): string {
  for (const path of paths) {
    const cell = asCell(getPathValue(record, path));
    if (cell !== '') {
      return cell;
    }
  }
  return '';
}

function formatTaskExtras(record: Record<string, unknown>): string[] {
  const extras: string[] = [];
  const steps = getOwn(record, 'steps');
  if (isPlainRecord(steps)) {
    const done = getOwn(steps, 'done');
    const total = getOwn(steps, 'total');
    if (typeof done === 'number' && typeof total === 'number' && total > 0) {
      extras.push(`${done} of ${total}`);
    }
  }
  const groupCode = asCell(getPathValue(record, 'group.code'));
  if (groupCode) extras.push(groupCode);
  const waitsFor = getOwn(record, 'waitsFor');
  if (Array.isArray(waitsFor) && waitsFor.length > 0) {
    const codes = waitsFor
      .map((entry) => (isPlainRecord(entry) ? asCell(getOwn(entry, 'code')) : ''))
      .filter((code) => code.length > 0);
    if (codes.length > 0) extras.push(`waits for ${codes.join(', ')}`);
  }
  return extras;
}

function formatTableRow(record: Record<string, unknown>, kind: ShortFormKind): string {
  const fields = (paths: readonly string[]) => paths.map((p) => asCell(getPathValue(record, p)));
  switch (kind) {
    case 'feature': {
      const colour = getPathValue(record, 'health.colour');
      return joinParts([...fields(SHORT_FORM_TABLE.feature.slice(0, 5)), colour === 'amber' || colour === 'red' ? 'late' : '']);
    }
    case 'task': {
      const isPrivate = getPathValue(record, SHORT_FORM_TABLE.task[6]) === true ? 'private' : '';
      const base = joinParts([...fields(SHORT_FORM_TABLE.task.slice(0, 6)), isPrivate]);
      const extras = formatTaskExtras(record);
      return extras.length > 0 ? `${base} | ${extras.join(' | ')}` : base;
    }
    case 'release':
    case 'milestone':
    case 'project': {
      const cols = SHORT_FORM_TABLE[kind];
      return joinParts([...fields(cols.slice(0, 3)), firstNonEmpty(record, cols.slice(3))]);
    }
    case 'group':
      return joinParts([...fields(SHORT_FORM_TABLE.group.slice(0, 2)), firstNonEmpty(record, SHORT_FORM_TABLE.group.slice(2))]);
    case 'workspace':
    case 'dependency':
    case 'module':
    case 'person':
      return joinParts(fields(SHORT_FORM_TABLE[kind]));
    case 'activity': {
      const cols = SHORT_FORM_TABLE.activity;
      return joinParts([
        asCell(getPathValue(record, cols[0])),
        firstNonEmpty(record, [cols[1], 'cause']),
        asCell(getPathValue(record, cols[2])),
        asCell(getPathValue(record, cols[3])),
        asCell(getPathValue(record, cols[4])),
        formatChanges(getPathValue(record, cols[5]))
      ]);
    }
  }
}

function formatWarningLines(record: Record<string, unknown>): string[] {
  const warnings = getOwn(record, 'warnings');
  if (!Array.isArray(warnings) || warnings.length === 0) {
    return [];
  }
  const lines: string[] = [];
  for (const warning of warnings) {
    if (typeof warning === 'string' && warning.length > 0) {
      lines.push(`warning: ${warning}`);
    } else if (isPlainRecord(warning)) {
      const text = getOwn(warning, 'text');
      const code = getOwn(warning, 'code');
      if (typeof text === 'string' && text.length > 0) {
        lines.push(`warning: ${text}`);
      } else if (typeof code === 'string' && code.length > 0) {
        lines.push(`warning: ${code}`);
      }
    }
  }
  return lines;
}

function formatHeader(
  count: number,
  kind: ShortFormKind | 'item',
  totalCount: unknown,
  nextCursor: unknown
): string {
  const [singular, plural] = kind === 'item' ? NOUNS.item : getOwn(NOUNS, kind) as readonly [string, string];
  const noun = count === 1 ? singular : plural;
  const countPart =
    typeof totalCount === 'number' && totalCount > count ? `${count} of ${totalCount} ${noun}` : `${count} ${noun}`;
  if (typeof nextCursor === 'string' && nextCursor.length > 0) {
    return `${countPart}, next page: cursor ${JSON.stringify(nextCursor)}`;
  }
  return countPart;
}

export function formatListShort(data: unknown, operationId?: string): string | undefined {
  if (!isPlainRecord(data)) {
    return undefined;
  }
  const keys = Object.keys(data);
  if (!keys.includes('items') || !keys.every((key) => LIST_ENVELOPE_KEYS.has(key))) {
    return undefined;
  }
  const items = getOwn(data, 'items');
  if (!Array.isArray(items)) {
    return undefined;
  }

  const kind = detectKind(items[0], operationId);
  const header = formatHeader(
    items.length,
    kind,
    getOwn(data, 'totalCount'),
    getOwn(data, 'nextCursor')
  );
  if (items.length === 0) {
    return header;
  }

  const lines: string[] = [header];
  for (const item of items) {
    if (!isPlainRecord(item)) {
      return undefined;
    }
    const row =
      kind === 'item'
        ? joinParts([
            asCell(getOwn(item, 'code')),
            asCell(getOwn(item, 'status')),
            asCell(getOwn(item, 'name')),
            firstNonEmpty(item, OTHER_DATE_KEYS)
          ])
        : formatTableRow(item, kind);
    if (row.length === 0) {
      return undefined;
    }
    lines.push(row);
    lines.push(...formatWarningLines(item));
  }
  return lines.join('\n');
}
