// FR-10, MC-AC27, MC-AC31

interface OmittedSummary {
  allowedActions: boolean;
  idKeys: Set<string>;
  versionKeys: Set<string>;
  emptyCount: number;
  falseCount: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIdKey(key: string): boolean {
  return key === 'id' || key === 'ids' || /[a-z0-9]Id$/.test(key) || /[a-z0-9]Ids$/.test(key);
}

function isVersionKey(key: string): boolean {
  return key === 'version' || key === 'versions';
}

function createOmittedSummary(): OmittedSummary {
  return {
    allowedActions: false,
    idKeys: new Set<string>(),
    versionKeys: new Set<string>(),
    emptyCount: 0,
    falseCount: 0
  };
}

function formatInlineValue(value: unknown, omitted: OmittedSummary): string | undefined {
  if (value === undefined || value === null || value === '') {
    omitted.emptyCount += 1;
    return undefined;
  }
  if (value === false) {
    omitted.falseCount += 1;
    return undefined;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      omitted.emptyCount += 1;
      return undefined;
    }
    const items: string[] = [];
    for (const entry of value) {
      const formatted = formatInlineValue(entry, omitted);
      if (formatted !== undefined) {
        items.push(formatted);
      }
    }
    if (items.length === 0) {
      omitted.emptyCount += 1;
      return undefined;
    }
    return items.join(', ');
  }
  if (isPlainRecord(value)) {
    const parts = collectObjectParts(value, omitted);
    if (parts.length === 0) {
      omitted.emptyCount += 1;
      return undefined;
    }
    return `{${parts.join(', ')}}`;
  }
  return String(value);
}

function collectObjectParts(
  record: Record<string, unknown>,
  omitted: OmittedSummary
): string[] {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === 'allowedActions') {
      omitted.allowedActions = true;
      continue;
    }
    if (isIdKey(key)) {
      omitted.idKeys.add(key);
      continue;
    }
    if (isVersionKey(key)) {
      omitted.versionKeys.add(key);
      continue;
    }
    if (value === undefined || value === null || value === '') {
      omitted.emptyCount += 1;
      continue;
    }
    if (value === false) {
      omitted.falseCount += 1;
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        omitted.emptyCount += 1;
        continue;
      }
      const items: string[] = [];
      for (const entry of value) {
        const formatted = formatInlineValue(entry, omitted);
        if (formatted !== undefined) {
          items.push(formatted);
        }
      }
      if (items.length === 0) {
        omitted.emptyCount += 1;
        continue;
      }
      parts.push(`${key}: ${isPlainRecord(value[0]) ? `[${items.join(', ')}]` : items.join(', ')}`);
      continue;
    }
    if (isPlainRecord(value)) {
      const nested = collectObjectParts(value, omitted);
      if (nested.length === 0) {
        omitted.emptyCount += 1;
        continue;
      }
      parts.push(`${key}: {${nested.join(', ')}}`);
      continue;
    }
    parts.push(`${key}: ${String(value)}`);
  }
  return parts;
}

function formatOmittedFooter(omitted: OmittedSummary): string | undefined {
  const parts: string[] = [];
  if (omitted.allowedActions) {
    parts.push('allowedActions');
  }
  if (omitted.idKeys.size > 0) {
    parts.push(
      omitted.idKeys.size <= 3
        ? [...omitted.idKeys].sort().join(', ')
        : `${omitted.idKeys.size} ID fields`
    );
  }
  if (omitted.versionKeys.size > 0) {
    parts.push([...omitted.versionKeys].sort().join(', '));
  }
  if (omitted.emptyCount > 0) {
    parts.push(`${omitted.emptyCount} empty`);
  }
  if (omitted.falseCount > 0) {
    parts.push(`${omitted.falseCount} false`);
  }
  if (parts.length === 0) {
    return undefined;
  }
  return `Left out: ${parts.join(', ')}. Use detail: "full" for the full answer.`;
}

export function formatGeneralShort(data: unknown): string {
  const omitted = createOmittedSummary();
  const lines: string[] = [];

  if (isPlainRecord(data)) {
    lines.push(...collectObjectParts(data, omitted));
  } else if (Array.isArray(data)) {
    if (data.length === 0) {
      lines.push('(empty list)');
    } else {
      for (const entry of data) {
        const formatted = formatInlineValue(entry, omitted);
        if (formatted !== undefined) {
          lines.push(formatted);
        }
      }
    }
  } else if (data === null || data === undefined || data === '') {
    lines.push('(empty)');
  } else {
    lines.push(String(data));
  }

  const footer = formatOmittedFooter(omitted);
  if (footer !== undefined) {
    lines.push(footer);
  }
  return lines.join('\n');
}
