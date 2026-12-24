// FR-10.10, MC-AC32, MC-AC34
import { isPlainObject } from '../tools/call.js';

export const MAX_ACTIVITY_LINES = 50;

const getOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.getOwnPropertyDescriptor(record, key)?.value;

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function sanitizeCell(raw: string): string {
  return raw.replace(/\s*(?:\||\r?\n|\r)\s*/g, ' ').trim();
}

function asCell(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return sanitizeCell(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function formatWho(entry: Record<string, unknown>): string {
  const actor = getOwn(entry, 'actor');
  const actorName = isPlainObject(actor) ? asCell(getOwn(actor, 'displayName')) : '';
  const via = getOwn(entry, 'via');
  const isMcp = isPlainObject(via) && getOwn(via, 'kind') === 'mcp';
  const keyName = isMcp ? asCell(getOwn(via, 'keyName')) : '';
  if (isMcp && keyName) {
    return actorName ? `${actorName} (via MCP: ${keyName})` : `via MCP: ${keyName}`;
  }
  if (actorName) return actorName;
  return asCell(getOwn(entry, 'cause')) || '-';
}

function formatEntryWhatParts(entry: Record<string, unknown>): string[] {
  const changes = getOwn(entry, 'changes');
  if (Array.isArray(changes) && changes.length > 0) {
    const parts: string[] = [];
    for (const raw of changes) {
      if (!isPlainObject(raw)) continue;
      const field = asCell(getOwn(raw, 'field')) || '-';
      const oldVal = asCell(getOwn(raw, 'oldValue')) || '-';
      const newVal = asCell(getOwn(raw, 'newValue')) || '-';
      parts.push(`${field} ${oldVal} -> ${newVal}`);
    }
    if (parts.length > 0) return parts;
  }
  const causeText = asCell(getOwn(entry, 'causeText'));
  const entryKind = asCell(getOwn(entry, 'entryKind')) || 'change';
  const person = getOwn(entry, 'person');
  const personName = isPlainObject(person) ? asCell(getOwn(person, 'name')) : '';
  if (personName) return [`${entryKind} ${personName}`];
  return [causeText ? `${entryKind} ${causeText}` : entryKind];
}

interface ParsedEntry {
  readonly dayKey: string;
  readonly time: string;
  readonly hasValidTime: boolean;
  readonly who: string;
  readonly itemKey: string;
  readonly itemLabel: string;
  readonly parts: string[];
}

function parseEntry(entry: Record<string, unknown>): ParsedEntry {
  const rawOccurred = asCell(getOwn(entry, 'occurredAt'));
  const ms = rawOccurred ? Date.parse(rawOccurred) : Number.NaN;
  const hasValidTime = !Number.isNaN(ms);
  const utcIso = hasValidTime ? new Date(ms).toISOString() : '';
  const dayKey = hasValidTime ? utcIso.slice(0, 10) : '-';
  const time = hasValidTime ? utcIso.slice(11, 16) : rawOccurred || '-';
  const item = getOwn(entry, 'item');
  const itemLabel = isPlainObject(item)
    ? asCell(getOwn(item, 'code')) || asCell(getOwn(item, 'name')) || '-'
    : '-';
  const itemKey = isPlainObject(item) ? asCell(getOwn(item, 'id')) || itemLabel : '-';
  return {
    dayKey,
    time,
    hasValidTime,
    who: formatWho(entry),
    itemKey,
    itemLabel,
    parts: formatEntryWhatParts(entry)
  };
}

function groupEntries(entries: readonly ParsedEntry[]): ParsedEntry[] {
  const grouped: ParsedEntry[] = [];
  for (const entry of entries) {
    const prev = grouped[grouped.length - 1];
    if (
      prev &&
      prev.hasValidTime &&
      entry.hasValidTime &&
      prev.dayKey === entry.dayKey &&
      prev.time === entry.time &&
      prev.who === entry.who &&
      prev.itemKey === entry.itemKey
    ) {
      prev.parts.push(...entry.parts);
    } else {
      grouped.push({ ...entry, parts: [...entry.parts] });
    }
  }
  return grouped;
}

export function formatActivityShort(data: unknown): string {
  if (!isPlainObject(data) || !Array.isArray(getOwn(data, 'items'))) {
    return JSON.stringify(data);
  }
  const rawItems = (getOwn(data, 'items') as unknown[]).filter(isPlainObject);
  const nextCursor = asNonEmpty(getOwn(data, 'nextCursor'));
  if (rawItems.length === 0) return '0 changes';

  const sorted = [...rawItems].sort((a, b) => {
    const ta = Date.parse(asCell(getOwn(a, 'occurredAt')));
    const tb = Date.parse(asCell(getOwn(b, 'occurredAt')));
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });

  const shown = sorted.slice(0, MAX_ACTIVITY_LINES).map(parseEntry);
  const remaining = sorted.length - shown.length;
  const uniqueActors = new Set(shown.map((entry) => entry.who));
  const soleWho = uniqueActors.size === 1 ? shown[0]?.who : undefined;
  const grouped = groupEntries(shown);

  const lines: string[] = [];
  let lastDay = '';
  let lastWho: string | undefined;

  for (const entry of grouped) {
    if (entry.dayKey !== lastDay) {
      if (lastDay === '') {
        const base = entry.dayKey === '-' ? 'UTC' : `${entry.dayKey} (UTC)`;
        lines.push(soleWho !== undefined ? `${base} | all by ${soleWho}` : base);
      } else {
        lines.push(entry.dayKey);
      }
      lastDay = entry.dayKey;
    }
    const what = entry.parts.join('; ');
    if (soleWho !== undefined || entry.who === lastWho) {
      lines.push(`${entry.time}|${entry.itemLabel}|${what}`);
    } else {
      lines.push(`${entry.time}|${entry.who}|${entry.itemLabel}|${what}`);
      lastWho = entry.who;
    }
  }

  if (remaining > 0 && nextCursor) {
    lines.push(`${remaining} more here, plus more pages. Call what_changed with cursor "${nextCursor}".`);
  } else if (remaining > 0) {
    lines.push(`${remaining} more. Narrow with since/item, or detail: "full".`);
  } else if (nextCursor) {
    lines.push(`More available. Call what_changed with cursor "${nextCursor}".`);
  }
  return lines.join('\n');
}
