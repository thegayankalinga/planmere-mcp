// FR-10.13
import { isPlainObject } from '../tools/call.js';

export const UP_NEXT_PAGE_LIMIT = 10;

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function sanitizeLine(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r?\n|\r/g, ' ').trim();
}

function getWorkspaceKey(item: Record<string, unknown>): string {
  const ws = getOwn(item, 'workspace');
  if (!isPlainObject(ws)) return '';
  return sanitizeLine(getOwn(ws, 'id')) || sanitizeLine(getOwn(ws, 'name'));
}

function getWorkspaceName(item: Record<string, unknown>): string {
  const ws = getOwn(item, 'workspace');
  if (!isPlainObject(ws)) return '';
  return sanitizeLine(getOwn(ws, 'name'));
}

function getProjectLabel(item: Record<string, unknown>): string {
  const proj = getOwn(item, 'project');
  if (!isPlainObject(proj)) return '';
  return sanitizeLine(getOwn(proj, 'code')) || sanitizeLine(getOwn(proj, 'name'));
}

function hasMultipleWorkspaces(items: readonly Record<string, unknown>[]): boolean {
  const keys = new Set<string>();
  for (const item of items) {
    const key = getWorkspaceKey(item);
    if (key.length > 0) keys.add(key);
    if (keys.size > 1) return true;
  }
  return false;
}

function formatUpNextRow(item: Record<string, unknown>, multiWorkspace: boolean): string {
  const code = sanitizeLine(getOwn(item, 'code'));
  const title = sanitizeLine(getOwn(item, 'title'));
  const reason = sanitizeLine(getOwn(item, 'reason'));
  const project = getProjectLabel(item);
  const parts: string[] = code.length > 0 ? [code, title, reason, project] : [title, reason, project];
  if (multiWorkspace) {
    parts.push(getWorkspaceName(item));
  }
  return parts.filter((part) => part.length > 0).join(' | ');
}

function formatNothingToDo(waitingCount: number): string {
  if (waitingCount === 1) return 'Nothing to do now. 1 is waiting.';
  if (waitingCount > 1) return `Nothing to do now. ${waitingCount} are waiting.`;
  return 'Nothing to do now.';
}

export interface UpNextFormatOptions {
  readonly hasCursor?: boolean;
}

function getExtraItemLabel(item: Record<string, unknown>): string {
  const code = sanitizeLine(getOwn(item, 'code'));
  if (code.length > 0) return code;
  return sanitizeLine(getOwn(item, 'title'));
}

function formatMoreHere(extra: readonly Record<string, unknown>[]): string {
  const labels = extra.map(getExtraItemLabel).filter((label) => label.length > 0);
  if (labels.length === 0) return `${extra.length} more here.`;
  return `${extra.length} more here: ${labels.join(', ')}.`;
}

export function formatUpNextShort(data: unknown, options: UpNextFormatOptions = {}): string {
  if (!isPlainObject(data) || !Array.isArray(getOwn(data, 'items'))) {
    return JSON.stringify(data);
  }
  const rawItems = (getOwn(data, 'items') as unknown[]).filter(isPlainObject);
  const shown = rawItems.slice(0, UP_NEXT_PAGE_LIMIT);
  const rawTotal = getOwn(data, 'totalCount');
  const totalCount = typeof rawTotal === 'number' && Number.isFinite(rawTotal) ? rawTotal : rawItems.length;
  const rawWaiting = getOwn(data, 'waitingCount');
  const waitingCount = typeof rawWaiting === 'number' && Number.isFinite(rawWaiting) ? rawWaiting : 0;
  const nextCursor = asNonEmpty(getOwn(data, 'nextCursor'));
  const hasCursor = options.hasCursor === true;

  if (shown.length === 0) {
    return formatNothingToDo(waitingCount);
  }

  const multiWorkspace = hasMultipleWorkspaces(shown);
  const header = `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`;
  const lines: string[] = [header, ...shown.map((item) => formatUpNextRow(item, multiWorkspace))];

  if (hasCursor) {
    if (nextCursor) {
      lines.push(`More to come. Next page: what_is_next with cursor "${nextCursor}"`);
    }
  } else {
    const remaining = Math.max(0, totalCount - shown.length);
    if (remaining > 0 && nextCursor) {
      lines.push(`${remaining} more. Next page: what_is_next with cursor "${nextCursor}"`);
    } else if (nextCursor) {
      lines.push(`More to come. Next page: what_is_next with cursor "${nextCursor}"`);
    } else if (remaining > 0) {
      lines.push(`${remaining} more.`);
    }
  }
  return lines.join('\n');
}

export interface FilteredUpNextFormatInput {
  readonly items: readonly Record<string, unknown>[];
  readonly projectLabel: string;
  readonly pagesRead: number;
  readonly nextCursor: string | undefined;
  readonly hasCursor?: boolean;
}

export function formatFilteredUpNextShort(input: FilteredUpNextFormatInput): string {
  const shown = input.items.slice(0, UP_NEXT_PAGE_LIMIT);
  const extra = input.items.slice(UP_NEXT_PAGE_LIMIT);
  const unreadPages = input.nextCursor !== undefined;
  const pagesWord = input.pagesRead === 1 ? 'page' : 'pages';
  const nextHint = input.nextCursor
    ? `Next page: what_is_next with cursor "${input.nextCursor}" and project "${input.projectLabel}"`
    : undefined;

  if (shown.length === 0) {
    if (unreadPages && nextHint) {
      const scope = input.hasCursor ? 'next' : 'first';
      return `Nothing found in ${input.projectLabel} across the ${scope} ${input.pagesRead} ${pagesWord}. Not all pages were read. ${nextHint}`;
    }
    return `Nothing to do now in ${input.projectLabel}.`;
  }

  const multiWorkspace = hasMultipleWorkspaces(shown);
  const header =
    !unreadPages && extra.length === 0
      ? `${shown.length} ${shown.length === 1 ? 'item' : 'items'} in ${input.projectLabel}`
      : `${shown.length}+ items in ${input.projectLabel}`;
  const lines: string[] = [header, ...shown.map((item) => formatUpNextRow(item, multiWorkspace))];

  if (extra.length > 0) {
    lines.push(formatMoreHere(extra));
  }
  if (unreadPages && nextHint) {
    lines.push(`Not all pages were read (checked ${input.pagesRead} ${pagesWord}). ${nextHint}`);
  }
  return lines.join('\n');
}
