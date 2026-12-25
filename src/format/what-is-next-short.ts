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

export function formatUpNextShort(data: unknown): string {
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

  if (shown.length === 0) {
    return formatNothingToDo(waitingCount);
  }

  const multiWorkspace = hasMultipleWorkspaces(shown);
  const header = `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`;
  const lines: string[] = [header, ...shown.map((item) => formatUpNextRow(item, multiWorkspace))];

  const remaining = Math.max(0, totalCount - shown.length);
  if (remaining > 0 && nextCursor) {
    lines.push(`${remaining} more. Next page: run_operation getMyUpNext (cursor: "${nextCursor}")`);
  } else if (nextCursor) {
    lines.push(`More available. Next page: run_operation getMyUpNext (cursor: "${nextCursor}")`);
  } else if (remaining > 0) {
    lines.push(`${remaining} more.`);
  }
  return lines.join('\n');
}

export interface FilteredUpNextFormatInput {
  readonly items: readonly Record<string, unknown>[];
  readonly projectLabel: string;
  readonly pagesRead: number;
  readonly nextCursor: string | undefined;
}

export function formatFilteredUpNextShort(input: FilteredUpNextFormatInput): string {
  const shown = input.items.slice(0, UP_NEXT_PAGE_LIMIT);
  const extraInReadPages = Math.max(0, input.items.length - shown.length);
  const unreadPages = input.nextCursor !== undefined;

  if (shown.length === 0) {
    if (unreadPages) {
      return `Nothing found in ${input.projectLabel} across the first ${input.pagesRead} pages. Not all pages were read. Next page: run_operation getMyUpNext (cursor: "${input.nextCursor}")`;
    }
    return `Nothing to do now in ${input.projectLabel}.`;
  }

  const multiWorkspace = hasMultipleWorkspaces(shown);
  const header =
    !unreadPages && extraInReadPages === 0
      ? `${shown.length} ${shown.length === 1 ? 'item' : 'items'} in ${input.projectLabel}`
      : `${shown.length}+ items in ${input.projectLabel}`;
  const lines: string[] = [header, ...shown.map((item) => formatUpNextRow(item, multiWorkspace))];

  if (unreadPages && extraInReadPages > 0) {
    lines.push(
      `${extraInReadPages} more in read pages. Not all pages were read (checked ${input.pagesRead} pages). Next page: run_operation getMyUpNext (cursor: "${input.nextCursor}")`
    );
  } else if (unreadPages) {
    lines.push(
      `Not all pages were read (checked ${input.pagesRead} pages). Next page: run_operation getMyUpNext (cursor: "${input.nextCursor}")`
    );
  } else if (extraInReadPages > 0) {
    lines.push(`${extraInReadPages} more in ${input.projectLabel}.`);
  }
  return lines.join('\n');
}
