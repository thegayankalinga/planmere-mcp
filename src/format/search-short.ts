// FR-10, MC-AC27
const SEARCH_ENVELOPE_KEYS = new Set(['items', 'nextCursor', 'totalCount']);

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

function isGoToResultItem(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return false;
  }
  const inner = getOwn(value, 'item');
  return (
    isPlainRecord(inner) &&
    typeof getOwn(inner, 'kind') === 'string' &&
    'project' in value &&
    'status' in value
  );
}

function formatSearchHeader(count: number, totalCount: unknown, nextCursor: unknown): string {
  const noun = count === 1 ? 'item' : 'items';
  const countPart =
    typeof totalCount === 'number' && totalCount > count
      ? `${count} of ${totalCount} ${noun}`
      : `${count} ${noun}`;
  if (typeof nextCursor === 'string' && nextCursor.length > 0) {
    return `${countPart}, next page: cursor ${JSON.stringify(nextCursor)}`;
  }
  return countPart;
}

export function formatSearchShort(data: unknown, operationId?: string): string | undefined {
  if (!isPlainRecord(data)) {
    return undefined;
  }
  const keys = Object.keys(data);
  if (!keys.includes('items') || !keys.every((key) => SEARCH_ENVELOPE_KEYS.has(key))) {
    return undefined;
  }
  const items = getOwn(data, 'items');
  if (!Array.isArray(items)) {
    return undefined;
  }

  const isSearchOp = operationId === 'searchWorkspaceGoTo';
  if (!isSearchOp && (items.length === 0 || !items.every(isGoToResultItem))) {
    return undefined;
  }

  const header = formatSearchHeader(items.length, getOwn(data, 'totalCount'), getOwn(data, 'nextCursor'));
  if (items.length === 0) {
    return header;
  }

  const lines: string[] = [header];
  for (const entry of items) {
    if (!isGoToResultItem(entry)) {
      return undefined;
    }
    const row = joinParts([
      asCell(getPathValue(entry, 'item.code')),
      asCell(getOwn(entry, 'status')),
      asCell(getPathValue(entry, 'item.name')),
      asCell(getPathValue(entry, 'item.kind')),
      asCell(getPathValue(entry, 'project.code'))
    ]);
    if (row.length === 0) {
      return undefined;
    }
    lines.push(row);
  }
  return lines.join('\n');
}
