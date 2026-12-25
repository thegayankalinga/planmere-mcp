// FR-10.13
import { isPlainObject } from '../tools/call.js';

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

export interface FormatTaskGroupShortOptions {
  readonly fallbackName: string;
  readonly fallbackInOrder: boolean;
  readonly fallbackPrivate: boolean;
  readonly reused: boolean;
  readonly skipped: readonly string[];
}

export function formatTaskGroupShort(data: unknown, opts: FormatTaskGroupShortOptions): string {
  const obj = isPlainObject(data) ? data : {};
  const group = isPlainObject(getOwn(obj, 'group'))
    ? (getOwn(obj, 'group') as Record<string, unknown>)
    : {};
  const rawTasks = getOwn(obj, 'tasks');
  const tasks = Array.isArray(rawTasks)
    ? rawTasks.filter((t): t is Record<string, unknown> => isPlainObject(t))
    : [];

  const code = asNonEmpty(getOwn(group, 'code')) ?? 'group';
  const status = asNonEmpty(getOwn(group, 'status')) ?? 'open';
  const name = asNonEmpty(getOwn(group, 'name')) ?? opts.fallbackName;
  const groupSummary = isPlainObject(getOwn(group, 'group'))
    ? (getOwn(group, 'group') as Record<string, unknown>)
    : undefined;
  const inOrder =
    (groupSummary ? getOwn(groupSummary, 'inOrder') : undefined) === true || opts.fallbackInOrder;
  const isPrivate = getOwn(group, 'private') === true || opts.fallbackPrivate;

  const headerParts = [
    code,
    status,
    name,
    `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`
  ];
  if (inOrder) headerParts.push('in order');
  if (isPrivate) headerParts.push('private');
  if (opts.reused) headerParts.push('sent again');

  const lines = [headerParts.join(' | ')];
  for (const task of tasks) {
    const taskCode = asNonEmpty(getOwn(task, 'code')) ?? '-';
    const taskName = asNonEmpty(getOwn(task, 'name')) ?? '-';
    lines.push(`${taskCode} | ${taskName}`);
  }
  if (opts.skipped.length > 0) {
    lines.push(`Note: skipped workspace(s) with MCP disabled: ${opts.skipped.join(', ')}.`);
  }
  return lines.join('\n');
}
